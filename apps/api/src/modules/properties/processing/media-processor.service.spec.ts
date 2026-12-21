import {
  BadRequestException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { PropertyMediaType } from '../../../generated/prisma/enums.js';
import type { ClamAvScannerService } from '../storage/clamav-scanner.service.js';
import { MediaProcessorService } from './media-processor.service.js';

function createMockScanner(result: 'CLEAN' | 'INFECTED' | 'THROW') {
  return {
    scanBuffer: vi.fn(() => {
      if (result === 'THROW') {
        return Promise.reject(new ServiceUnavailableException('ClamAV down'));
      }
      if (result === 'INFECTED') {
        return Promise.resolve({
          status: 'INFECTED' as const,
          signature: 'Win.Test.EICAR_HDB-1',
          rawResponse: 'stream: Win.Test.EICAR_HDB-1 FOUND',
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

describe('MediaProcessorService (Stage 3.4)', () => {
  it('re-encodes JPEG/PNG/WebP images, strips EXIF/GPS metadata, and verifies output', async () => {
    const rawWithExif = await sharp({
      create: {
        width: 120,
        height: 80,
        channels: 3,
        background: { r: 24, g: 110, b: 190 },
      },
    })
      .withExif({
        IFD0: { Make: 'RRJP-Test-Cam', Model: 'GPS-Leak-Model' },
        IFD3: {
          GPSLatitudeRef: 'N',
          GPSLatitude: '27/1 42/1 0/1',
          GPSLongitudeRef: 'E',
          GPSLongitude: '85/1 19/1 0/1',
        },
      })
      .jpeg()
      .toBuffer();

    const preMeta = await sharp(rawWithExif).metadata();
    expect(preMeta.exif).toBeDefined();

    const processor = new MediaProcessorService(createMockScanner('CLEAN'));
    const out = await processor.processImageBuffer({
      rawBytes: rawWithExif,
      mediaType: PropertyMediaType.IMAGE,
    });

    expect(out.exifStripped).toBe(true);
    expect(out.widthPx).toBe(120);
    expect(out.heightPx).toBe(80);
    expect(out.outputMimeType).toBe('image/jpeg');
    expect(out.originalSha256Hex).toHaveLength(64);
    expect(out.sanitizedSha256Hex).toHaveLength(64);
    expect(out.provenance.clamavStatus).toBe('CLEAN');
    expect(out.provenance.metadataStrippedVerified).toBe(true);

    const postMeta = await sharp(out.sanitizedBuffer).metadata();
    expect(postMeta.exif).toBeUndefined();
    expect(postMeta.xmp).toBeUndefined();
    expect(postMeta.iptc).toBeUndefined();
  });

  it('rejects SVG and spoofed MIME signatures fail-closed', async () => {
    const processor = new MediaProcessorService(createMockScanner('CLEAN'));
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );

    await expect(
      processor.processImageBuffer({
        rawBytes: svg,
        mediaType: PropertyMediaType.IMAGE,
      }),
    ).rejects.toThrow(BadRequestException);

    const textPayload = Buffer.from('not really a jpeg image payload at all');
    await expect(
      processor.processImageBuffer({
        rawBytes: textPayload,
        mediaType: PropertyMediaType.IMAGE,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects oversize buffers, corrupt JPEG data, infected scans, and unreachable scanner', async () => {
    const cleanProcessor = new MediaProcessorService(
      createMockScanner('CLEAN'),
    );

    await expect(
      cleanProcessor.processImageBuffer({
        rawBytes: Buffer.alloc(15 * 1024 * 1024 + 1),
        mediaType: PropertyMediaType.IMAGE,
      }),
    ).rejects.toThrow(BadRequestException);

    // Valid JPEG magic bytes followed by corrupt payload
    const corruptJpg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
      0xde, 0xad, 0xbe, 0xef,
    ]);
    await expect(
      cleanProcessor.processImageBuffer({
        rawBytes: corruptJpg,
        mediaType: PropertyMediaType.IMAGE,
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    const validPng = await sharp({
      create: {
        width: 32,
        height: 32,
        channels: 4,
        background: { r: 10, g: 20, b: 30, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const infectedProcessor = new MediaProcessorService(
      createMockScanner('INFECTED'),
    );
    await expect(
      infectedProcessor.processImageBuffer({
        rawBytes: validPng,
        mediaType: PropertyMediaType.FLOOR_PLAN,
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    const downProcessor = new MediaProcessorService(createMockScanner('THROW'));
    await expect(
      downProcessor.processImageBuffer({
        rawBytes: validPng,
        mediaType: PropertyMediaType.IMAGE,
      }),
    ).rejects.toThrow(ServiceUnavailableException);
  });
});
