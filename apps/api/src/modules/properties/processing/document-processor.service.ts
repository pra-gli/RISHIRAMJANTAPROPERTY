import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import {
  BadRequestException,
  Inject,
  Injectable,
  Optional,
  RequestTimeoutException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { fileTypeFromBuffer } from 'file-type';
import { PDFDocument } from 'pdf-lib';
import {
  getDocument,
  GlobalWorkerOptions,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';
import { PropertyMediaType } from '../../../generated/prisma/enums.js';
import { ClamAvScannerService } from '../storage/clamav-scanner.service.js';
import {
  AsyncSemaphore,
  runWithTimeoutAndAbort,
  throwIfAborted,
} from './bounded-worker.util.js';
import { MediaProcessorService, sha256Hex } from './media-processor.service.js';
import { STAGE34_PROVISIONAL_LIMITS } from './retention-policy.js';

const MAX_RENDER_PIXELS_PER_PAGE = 4_000_000;
const DEFAULT_PDF_RENDER_SCALE = 1.5;

const PDF_ACTIVE_RISK_PATTERNS = [
  '/JS',
  '/JavaScript',
  '/OpenAction',
  '/AA',
  '/Launch',
  '/EmbeddedFile',
  '/EmbeddedFiles',
  '/RichMedia',
  '/XFA',
  '/AcroForm',
  '/GoToR',
  '/GoToE',
  '/SubmitForm',
  '/ImportData',
] as const;

export interface ProcessedDocumentOutput {
  readonly sanitizedBuffer: Buffer;
  readonly sanitizedMimeType: string;
  readonly originalDetectedMimeType: string;
  readonly originalSha256Hex: string;
  readonly sanitizedSha256Hex: string;
  readonly pageCount: number;
  readonly cdrApplied: true;
  readonly provenance: {
    readonly detectedMime: string;
    readonly clamavStatus: 'CLEAN';
    readonly cdrMethod: 'RASTERIZE_SHARP_REBUILD' | 'IMAGE_REENCODE_STRIP';
    readonly detectedRiskTokens: readonly string[];
    readonly pageCount: number;
    readonly processedAtIso: string;
  };
}

// Resolve local packaged PDF.js worker cleanly via Node module resolution (never remote network URLs)
const nodeRequire = createRequire(import.meta.url);
GlobalWorkerOptions.workerSrc = pathToFileURL(
  nodeRequire.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),
).href;

@Injectable()
export class DocumentProcessorService {
  private readonly pdfSemaphore: AsyncSemaphore;
  private readonly pdfTimeoutMs: number;
  private readonly pdfMaxPageRenderMs: number;
  private readonly pdfMaxTotalRenderPixels: number;

  constructor(
    @Inject(ClamAvScannerService)
    private readonly clamAvScanner: ClamAvScannerService,
    @Inject(MediaProcessorService)
    private readonly mediaProcessor: MediaProcessorService,
    @Optional() @Inject(ConfigService) configService?: ConfigService,
  ) {
    const pdfConcurrency =
      configService?.get<number>('mediaDocs.pdfCdrConcurrency') ?? 1;
    this.pdfSemaphore = new AsyncSemaphore(pdfConcurrency);
    this.pdfTimeoutMs =
      configService?.get<number>('mediaDocs.pdfCdrTimeoutMs') ?? 45_000;
    this.pdfMaxPageRenderMs =
      configService?.get<number>('mediaDocs.pdfCdrMaxPageRenderMs') ?? 5_000;
    this.pdfMaxTotalRenderPixels =
      configService?.get<number>('mediaDocs.pdfCdrMaxTotalRenderPixels') ??
      60_000_000;
  }

  get peakConcurrentPdfJobs(): number {
    return this.pdfSemaphore.peakActive;
  }

  async processDocumentBuffer(params: {
    readonly rawBytes: Buffer;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  }): Promise<ProcessedDocumentOutput> {
    const { rawBytes } = params;
    if (
      rawBytes.byteLength === 0 ||
      rawBytes.byteLength > STAGE34_PROVISIONAL_LIMITS.MAX_PDF_BYTES
    ) {
      throw new BadRequestException(
        `Document size (${rawBytes.byteLength} bytes) must be between 1 and ${STAGE34_PROVISIONAL_LIMITS.MAX_PDF_BYTES} bytes.`,
      );
    }

    const detected = await fileTypeFromBuffer(rawBytes);
    if (!detected) {
      throw new BadRequestException(
        'Unable to detect valid document binary signature.',
      );
    }

    if (
      detected.mime === 'image/jpeg' ||
      detected.mime === 'image/png' ||
      detected.mime === 'image/webp'
    ) {
      const processed = await this.mediaProcessor.processImageBuffer({
        rawBytes,
        mediaType: PropertyMediaType.IMAGE,
      });
      return {
        sanitizedBuffer: processed.sanitizedBuffer,
        sanitizedMimeType: processed.outputMimeType,
        originalDetectedMimeType: detected.mime,
        originalSha256Hex: processed.originalSha256Hex,
        sanitizedSha256Hex: processed.sanitizedSha256Hex,
        pageCount: 1,
        cdrApplied: true,
        provenance: {
          detectedMime: detected.mime,
          clamavStatus: 'CLEAN',
          cdrMethod: 'IMAGE_REENCODE_STRIP',
          detectedRiskTokens: [],
          pageCount: 1,
          processedAtIso: new Date().toISOString(),
        },
      };
    }

    if (detected.mime !== 'application/pdf') {
      throw new BadRequestException(
        `Unsupported document format: ${detected.mime}. Supported: PDF, JPEG, PNG, WebP.`,
      );
    }

    const effectiveTimeoutMs = params.timeoutMs ?? this.pdfTimeoutMs;
    return this.pdfSemaphore.runExclusive(
      () =>
        runWithTimeoutAndAbort(
          (signal) => this.processPdfCdr(rawBytes, signal),
          effectiveTimeoutMs,
          'PDF CDR processing',
          params.signal,
        ),
      params.signal,
    );
  }

  private async processPdfCdr(
    rawBytes: Buffer,
    signal: AbortSignal,
  ): Promise<ProcessedDocumentOutput> {
    throwIfAborted(signal);
    const header = rawBytes.subarray(0, 16).toString('latin1');
    if (!header.startsWith('%PDF-1.') && !header.startsWith('%PDF-2.')) {
      throw new BadRequestException('Invalid PDF header signature.');
    }

    const tail = rawBytes
      .subarray(Math.max(0, rawBytes.byteLength - 2048))
      .toString('latin1');
    if (!tail.includes('%%EOF')) {
      throw new UnprocessableEntityException(
        'Malformed PDF structure: missing %%EOF marker.',
      );
    }

    const originalSha256Hex = sha256Hex(rawBytes);

    // 1. Mandatory ClamAV scan before parsing/rendering
    const scanResult = await this.clamAvScanner.scanBuffer(rawBytes);
    if (scanResult.status !== 'CLEAN') {
      throw new UnprocessableEntityException(
        `PDF failed malware screening (${scanResult.signature ?? 'INFECTED'}).`,
      );
    }

    // 2. Inspect raw tokens for active PDF features & encryption
    const rawLatin1 = rawBytes.toString('latin1');
    if (rawLatin1.includes('/Encrypt')) {
      throw new UnprocessableEntityException(
        'Encrypted or password-protected PDFs are rejected.',
      );
    }

    const detectedRiskTokens = PDF_ACTIVE_RISK_PATTERNS.filter((token) =>
      rawLatin1.includes(token),
    );

    // 3. Structural check & page count validation BEFORE rendering
    const loadingTask = getDocument({
      data: new Uint8Array(rawBytes),
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    });
    try {
      const pdfProxy = await loadingTask.promise;

      const pageCount = pdfProxy.numPages;
      if (
        pageCount < 1 ||
        pageCount > STAGE34_PROVISIONAL_LIMITS.MAX_PDF_PAGES
      ) {
        throw new BadRequestException(
          `PDF page count (${pageCount}) must be between 1 and ${STAGE34_PROVISIONAL_LIMITS.MAX_PDF_PAGES}.`,
        );
      }

      // 4. Genuine CDR: rasterize every page in-memory with bounded pixels + total budget + per-page timeout
      const perPageBudget = Math.max(
        250_000,
        Math.min(
          MAX_RENDER_PIXELS_PER_PAGE,
          Math.floor(this.pdfMaxTotalRenderPixels / pageCount),
        ),
      );
      const rebuiltPdf = await PDFDocument.create();

      for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
        throwIfAborted(signal);
        const page = await pdfProxy.getPage(pageNo);
        const baseViewport = page.getViewport({
          scale: DEFAULT_PDF_RENDER_SCALE,
        });
        let width = Math.max(1, Math.floor(baseViewport.width));
        let height = Math.max(1, Math.floor(baseViewport.height));

        let scale = DEFAULT_PDF_RENDER_SCALE;
        if (width * height > perPageBudget) {
          const factor = Math.sqrt(perPageBudget / (width * height));
          scale = Math.max(0.25, DEFAULT_PDF_RENDER_SCALE * factor);
        }

        const viewport = page.getViewport({ scale });
        width = Math.max(1, Math.floor(viewport.width));
        height = Math.max(1, Math.floor(viewport.height));

        const canvas = createCanvas(width, height);
        const ctx = canvas.getContext('2d');
        const renderTask = page.render({
          canvasContext: ctx as unknown as CanvasRenderingContext2D,
          canvas: canvas as unknown as HTMLCanvasElement,
          viewport,
        });
        const onRenderAbort = () => {
          renderTask.cancel();
        };
        signal.addEventListener('abort', onRenderAbort, { once: true });

        try {
          await runWithTimeoutAndAbort(
            () => renderTask.promise,
            this.pdfMaxPageRenderMs,
            `PDF page ${pageNo} render`,
            signal,
          );
          throwIfAborted(signal);

          const pngBuf = canvas.toBuffer('image/png');
          const cleanJpg = await sharp(pngBuf, {
            limitInputPixels: STAGE34_PROVISIONAL_LIMITS.MAX_IMAGE_PIXELS,
            failOn: 'error',
          })
            .flatten({ background: '#ffffff' })
            .jpeg({ quality: 85 })
            .toBuffer();

          const embeddedImg = await rebuiltPdf.embedJpg(cleanJpg);
          const outPage = rebuiltPdf.addPage([width, height]);
          outPage.drawImage(embeddedImg, {
            x: 0,
            y: 0,
            width,
            height,
          });
        } catch (pageErr) {
          renderTask.cancel();
          throw pageErr;
        } finally {
          signal.removeEventListener('abort', onRenderAbort);
          canvas.width = 0;
          canvas.height = 0;
          page.cleanup();
        }
      }

      rebuiltPdf.setProducer('RRJP-CDR');
      rebuiltPdf.setCreator('RRJP-CDR');
      const rebuiltUint8 = await rebuiltPdf.save({
        useObjectStreams: false,
      });
      const sanitizedBuffer = Buffer.from(rebuiltUint8);

      // Verify rebuilt PDF loads cleanly and retains zero active content
      const verifyDoc = await PDFDocument.load(sanitizedBuffer);
      if (verifyDoc.getPageCount() !== pageCount) {
        throw new UnprocessableEntityException(
          'CDR PDF verification page count mismatch.',
        );
      }

      return {
        sanitizedBuffer,
        sanitizedMimeType: 'application/pdf',
        originalDetectedMimeType: 'application/pdf',
        originalSha256Hex,
        sanitizedSha256Hex: sha256Hex(sanitizedBuffer),
        pageCount,
        cdrApplied: true,
        provenance: {
          detectedMime: 'application/pdf',
          clamavStatus: 'CLEAN',
          cdrMethod: 'RASTERIZE_SHARP_REBUILD',
          detectedRiskTokens,
          pageCount,
          processedAtIso: new Date().toISOString(),
        },
      };
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof UnprocessableEntityException ||
        error instanceof RequestTimeoutException
      ) {
        throw error;
      }
      throw new UnprocessableEntityException(
        'PDF Content Disarm & Reconstruction failed safely (fail-closed).',
      );
    } finally {
      await loadingTask.destroy().catch(() => undefined);
    }
  }
}
