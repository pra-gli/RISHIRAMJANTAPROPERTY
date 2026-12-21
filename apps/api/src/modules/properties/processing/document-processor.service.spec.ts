import {
  BadRequestException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PDFDocument, rgb } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import type { ClamAvScannerService } from '../storage/clamav-scanner.service.js';
import { DocumentProcessorService } from './document-processor.service.js';
import { MediaProcessorService } from './media-processor.service.js';

function createScanner(mode: 'CLEAN' | 'INFECTED' | 'THROW') {
  return {
    scanBuffer: vi.fn(() => {
      if (mode === 'THROW') {
        return Promise.reject(
          new ServiceUnavailableException('ClamAV offline'),
        );
      }
      if (mode === 'INFECTED') {
        return Promise.resolve({
          status: 'INFECTED' as const,
          signature: 'EICAR-Test-Signature',
          rawResponse: 'stream: EICAR-Test-Signature FOUND',
        });
      }
      return Promise.resolve({
        status: 'CLEAN' as const,
        signature: null,
        rawResponse: 'stream: OK',
      });
    }),
  } as unknown as ClamAvScannerService;
}

describe('DocumentProcessorService (Stage 3.4 PDF CDR)', () => {
  it('disarms and reconstructs multi-page PDFs with active tokens removed via rasterization', async () => {
    const doc = await PDFDocument.create();
    const p1 = doc.addPage([300, 200]);
    p1.drawRectangle({
      x: 20,
      y: 20,
      width: 100,
      height: 60,
      color: rgb(0.2, 0.4, 0.8),
    });
    const p2 = doc.addPage([300, 200]);
    p2.drawText('Lalpurja Evidence Sample', { x: 20, y: 100, size: 12 });

    const basePdf = Buffer.from(await doc.save({ useObjectStreams: false }));
    // Inject a harmless PDF comment containing /JavaScript and /OpenAction to simulate risky active-content marker detection
    const rawWithRiskToken = Buffer.from(
      basePdf
        .toString('latin1')
        .replace('%%EOF', '% /JavaScript /OpenAction\n%%EOF'),
      'latin1',
    );

    const scanner = createScanner('CLEAN');
    const processor = new DocumentProcessorService(
      scanner,
      new MediaProcessorService(scanner),
    );

    const result = await processor.processDocumentBuffer({
      rawBytes: rawWithRiskToken,
    });

    expect(result.cdrApplied).toBe(true);
    expect(result.pageCount).toBe(2);
    expect(result.sanitizedMimeType).toBe('application/pdf');
    expect(result.provenance.cdrMethod).toBe('RASTERIZE_SHARP_REBUILD');
    expect(result.provenance.detectedRiskTokens).toContain('/JavaScript');
    expect(result.provenance.detectedRiskTokens).toContain('/OpenAction');

    const rebuiltLatin1 = result.sanitizedBuffer.toString('latin1');
    expect(rebuiltLatin1).not.toContain('/JavaScript');
    expect(rebuiltLatin1).not.toContain('/OpenAction');

    const reloaded = await PDFDocument.load(result.sanitizedBuffer);
    expect(reloaded.getPageCount()).toBe(2);
  }, 15_000);

  it('rejects PDFs exceeding 50 pages BEFORE rendering', async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 51; i += 1) {
      doc.addPage([100, 100]);
    }
    const pdf51 = Buffer.from(await doc.save());

    const scanner = createScanner('CLEAN');
    const processor = new DocumentProcessorService(
      scanner,
      new MediaProcessorService(scanner),
    );

    await expect(
      processor.processDocumentBuffer({ rawBytes: pdf51 }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects encrypted PDFs, malformed PDFs, infected PDFs, and scanner outages fail-closed', async () => {
    const scanner = createScanner('CLEAN');
    const processor = new DocumentProcessorService(
      scanner,
      new MediaProcessorService(scanner),
    );

    const encryptedFake = Buffer.from(
      '%PDF-1.4\n1 0 obj << /Encrypt 2 0 R >> endobj\n%%EOF',
      'latin1',
    );
    await expect(
      processor.processDocumentBuffer({ rawBytes: encryptedFake }),
    ).rejects.toThrow(UnprocessableEntityException);

    const truncatedPdf = Buffer.from('%PDF-1.4\n1 0 obj\n', 'latin1');
    await expect(
      processor.processDocumentBuffer({ rawBytes: truncatedPdf }),
    ).rejects.toThrow(UnprocessableEntityException);

    const validDoc = await PDFDocument.create();
    validDoc.addPage([100, 100]);
    const validBytes = Buffer.from(await validDoc.save());

    const infectedScanner = createScanner('INFECTED');
    const infectedProcessor = new DocumentProcessorService(
      infectedScanner,
      new MediaProcessorService(infectedScanner),
    );
    await expect(
      infectedProcessor.processDocumentBuffer({ rawBytes: validBytes }),
    ).rejects.toThrow(UnprocessableEntityException);

    const offlineScanner = createScanner('THROW');
    const offlineProcessor = new DocumentProcessorService(
      offlineScanner,
      new MediaProcessorService(offlineScanner),
    );
    await expect(
      offlineProcessor.processDocumentBuffer({ rawBytes: validBytes }),
    ).rejects.toThrow(ServiceUnavailableException);
  });
});
