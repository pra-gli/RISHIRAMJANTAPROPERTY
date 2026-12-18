import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../database/prisma/prisma.service.js';
import { GisService } from './gis.service.js';

describe('GisService (unit)', () => {
  const mockPrisma = {
    $queryRaw: vi.fn(),
  } as unknown as PrismaService;

  const service = new GisService(mockPrisma);

  it('accepts valid WGS 84 coordinates', () => {
    expect(() => service.validateCoordinates(85.324, 27.7172)).not.toThrow();
  });

  it('rejects out-of-range longitude', () => {
    expect(() => service.validateCoordinates(181, 27.7172)).toThrow(
      BadRequestException,
    );
  });

  it('rejects out-of-range latitude', () => {
    expect(() => service.validateCoordinates(85.324, -95)).toThrow(
      BadRequestException,
    );
  });

  it('rejects invalid SRID values', () => {
    expect(() => service.validateSrid(0)).toThrow(BadRequestException);
    expect(() => service.validateSrid(4326.5)).toThrow(BadRequestException);
  });

  it('rejects empty polygon WKT', async () => {
    await expect(service.inspectPolygonWkt('   ')).rejects.toThrow(
      BadRequestException,
    );
  });
});
