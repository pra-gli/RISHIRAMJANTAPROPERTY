import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma/prisma.service.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

describe('HealthController', () => {
  const mockConfigService = {
    get: vi.fn((key: string) => {
      const map: Record<string, string> = {
        'app.name': 'Rishi Ram Janta Property API',
        'app.version': '0.1.0',
        'app.env': 'test',
      };
      return map[key];
    }),
  } as unknown as ConfigService;

  it('returns API health metadata', () => {
    const mockPrisma = {} as PrismaService;
    const service = new HealthService(mockConfigService, mockPrisma);
    const controller = new HealthController(service);

    const result = controller.getHealth();

    expect(result.status).toBe('ok');
    expect(result.application).toBe('Rishi Ram Janta Property API');
    expect(result.version).toBe('0.1.0');
    expect(result.environment).toBe('test');
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
  });

  it('returns database and PostGIS health metadata', async () => {
    const mockPrisma = {
      verifyDatabaseConnection: vi.fn().mockResolvedValue({
        database_name: 'rishi_property',
        postgres_version: 'PostgreSQL 17.12',
        postgis_version: '3.7 USE_GEOS=1 USE_PROJ=1 USE_STATS=1',
      }),
    } as unknown as PrismaService;

    const service = new HealthService(mockConfigService, mockPrisma);
    const controller = new HealthController(service);

    const result = await controller.getDatabaseHealth();

    expect(result.status).toBe('up');
    expect(result.database).toBe('rishi_property');
    expect(result.postgresqlVersion).toContain('PostgreSQL 17');
    expect(result.postgisVersion).toContain('3.7');
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
  });

  it('throws ServiceUnavailableException when database check fails without exposing secrets', async () => {
    const mockPrisma = {
      verifyDatabaseConnection: vi
        .fn()
        .mockRejectedValue(new Error('connection refused')),
    } as unknown as PrismaService;

    const service = new HealthService(mockConfigService, mockPrisma);
    const controller = new HealthController(service);

    await expect(controller.getDatabaseHealth()).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});
