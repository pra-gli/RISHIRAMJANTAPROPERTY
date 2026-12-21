import { createHash } from 'node:crypto';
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
import sharp, { type Metadata } from 'sharp';
import { PropertyMediaType } from '../../../generated/prisma/enums.js';
import { ClamAvScannerService } from '../storage/clamav-scanner.service.js';
import {
  runWithTimeoutAndAbort,
  throwIfAborted,
} from './bounded-worker.util.js';
import { STAGE34_PROVISIONAL_LIMITS } from './retention-policy.js';

// Bound libvips internal thread pool & cache so in-process uploads never balloon native memory
sharp.cache(false);
sharp.concurrency(1);

const ALLOWED_IMAGE_MIME_TYPES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export interface ProcessedMediaOutput {
  readonly sanitizedBuffer: Buffer;
  readonly outputMimeType: 'image/webp' | 'image/jpeg' | 'image/png';
  readonly outputExtension: 'webp' | 'jpg' | 'png';
  readonly widthPx: number;
  readonly heightPx: number;
  readonly originalSha256Hex: string;
  readonly sanitizedSha256Hex: string;
  readonly exifStripped: true;
  readonly provenance: {
    readonly detectedMime: string;
    readonly clamavStatus: 'CLEAN';
    readonly decoderVerified: true;
    readonly metadataStrippedVerified: true;
    readonly processedAtIso: string;
  };
}

@Injectable()
export class MediaProcessorService {
  private readonly defaultTimeoutMs: number;

  constructor(
    @Inject(ClamAvScannerService)
    private readonly clamAvScanner: ClamAvScannerService,
    @Optional() @Inject(ConfigService) configService?: ConfigService,
  ) {
    this.defaultTimeoutMs =
      configService?.get<number>('mediaDocs.mediaProcessingTimeoutMs') ??
      30_000;
  }

  async processImageBuffer(params: {
    readonly rawBytes: Buffer;
    readonly mediaType: PropertyMediaType;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  }): Promise<ProcessedMediaOutput> {
    const effectiveTimeoutMs = params.timeoutMs ?? this.defaultTimeoutMs;
    return runWithTimeoutAndAbort(
      (signal) =>
        this.processImageBufferInternal({
          rawBytes: params.rawBytes,
          mediaType: params.mediaType,
          signal,
        }),
      effectiveTimeoutMs,
      'Media processing',
      params.signal,
    );
  }

  private async processImageBufferInternal(params: {
    readonly rawBytes: Buffer;
    readonly mediaType: PropertyMediaType;
    readonly signal: AbortSignal;
  }): Promise<ProcessedMediaOutput> {
    const { rawBytes, mediaType, signal } = params;
    throwIfAborted(signal);
    const maxBytes =
      mediaType === PropertyMediaType.FLOOR_PLAN
        ? STAGE34_PROVISIONAL_LIMITS.MAX_FLOORPLAN_BYTES
        : STAGE34_PROVISIONAL_LIMITS.MAX_REGULAR_IMAGE_BYTES;

    if (rawBytes.byteLength === 0 || rawBytes.byteLength > maxBytes) {
      throw new BadRequestException(
        `Media size (${rawBytes.byteLength} bytes) must be between 1 and ${maxBytes} bytes.`,
      );
    }

    // Detect SVG / XML masquerading early before magic-byte sniffing
    const headText = rawBytes
      .subarray(0, Math.min(512, rawBytes.byteLength))
      .toString('utf8')
      .trimStart()
      .toLowerCase();
    if (headText.startsWith('<svg') || headText.startsWith('<?xml')) {
      throw new BadRequestException(
        'SVG and XML payloads are strictly rejected for media.',
      );
    }

    const detected = await fileTypeFromBuffer(rawBytes);
    if (!detected || !ALLOWED_IMAGE_MIME_TYPES.has(detected.mime)) {
      throw new BadRequestException(
        `Unsupported or spoofed image binary signature: ${detected?.mime ?? 'unknown'}.`,
      );
    }

    const originalSha256Hex = sha256Hex(rawBytes);

    // Mandatory ClamAV malware scan
    throwIfAborted(signal);
    const scanResult = await this.clamAvScanner.scanBuffer(rawBytes);
    if (scanResult.status !== 'CLEAN') {
      throw new UnprocessableEntityException(
        `Media failed malware screening (${scanResult.signature ?? 'INFECTED'}).`,
      );
    }

    // Bounded decode and resolution validation
    throwIfAborted(signal);
    let inputMeta: Metadata;
    try {
      inputMeta = await sharp(rawBytes, {
        limitInputPixels: STAGE34_PROVISIONAL_LIMITS.MAX_IMAGE_PIXELS,
        failOn: 'error',
      }).metadata();
    } catch {
      throw new UnprocessableEntityException(
        'Uploaded image failed strict binary decoder validation.',
      );
    }

    const width = inputMeta.width ?? 0;
    const height = inputMeta.height ?? 0;
    if (
      width <= 0 ||
      height <= 0 ||
      width > STAGE34_PROVISIONAL_LIMITS.MAX_IMAGE_WIDTH ||
      height > STAGE34_PROVISIONAL_LIMITS.MAX_IMAGE_HEIGHT ||
      width * height > STAGE34_PROVISIONAL_LIMITS.MAX_IMAGE_PIXELS
    ) {
      throw new BadRequestException(
        `Image dimensions (${width}x${height}) exceed safety limits (10000x10000, 40MP).`,
      );
    }

    // Re-encode pixels (bake orientation first, omit .withMetadata() to strip all EXIF/GPS/XMP/IPTC)
    throwIfAborted(signal);
    let sanitizedBuffer: Buffer;
    let outputMimeType: ProcessedMediaOutput['outputMimeType'];
    let outputExtension: ProcessedMediaOutput['outputExtension'];
    try {
      const pipeline = sharp(rawBytes, {
        limitInputPixels: STAGE34_PROVISIONAL_LIMITS.MAX_IMAGE_PIXELS,
        failOn: 'error',
      }).rotate();

      if (detected.mime === 'image/png') {
        sanitizedBuffer = await pipeline
          .png({ compressionLevel: 9 })
          .toBuffer();
        outputMimeType = 'image/png';
        outputExtension = 'png';
      } else if (detected.mime === 'image/webp') {
        sanitizedBuffer = await pipeline.webp({ quality: 88 }).toBuffer();
        outputMimeType = 'image/webp';
        outputExtension = 'webp';
      } else {
        sanitizedBuffer = await pipeline
          .jpeg({ quality: 88, mozjpeg: true })
          .toBuffer();
        outputMimeType = 'image/jpeg';
        outputExtension = 'jpg';
      }
    } catch (err) {
      if (err instanceof RequestTimeoutException) {
        throw err;
      }
      throw new UnprocessableEntityException(
        'Failed to re-encode and strip metadata from image.',
      );
    }

    // Independent verification pass confirming output decodes cleanly and zero EXIF/XMP/IPTC remain
    throwIfAborted(signal);
    const verifyMeta = await sharp(sanitizedBuffer, {
      limitInputPixels: STAGE34_PROVISIONAL_LIMITS.MAX_IMAGE_PIXELS,
      failOn: 'error',
    }).metadata();

    if (
      verifyMeta.exif !== undefined ||
      verifyMeta.xmp !== undefined ||
      verifyMeta.iptc !== undefined ||
      !verifyMeta.width ||
      !verifyMeta.height
    ) {
      throw new UnprocessableEntityException(
        'Post-processing verification failed: residual EXIF/XMP/IPTC metadata detected.',
      );
    }

    const sanitizedSha256Hex = sha256Hex(sanitizedBuffer);

    return {
      sanitizedBuffer,
      outputMimeType,
      outputExtension,
      widthPx: verifyMeta.width,
      heightPx: verifyMeta.height,
      originalSha256Hex,
      sanitizedSha256Hex,
      exifStripped: true,
      provenance: {
        detectedMime: detected.mime,
        clamavStatus: 'CLEAN',
        decoderVerified: true,
        metadataStrippedVerified: true,
        processedAtIso: new Date().toISOString(),
      },
    };
  }
}

export function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}
