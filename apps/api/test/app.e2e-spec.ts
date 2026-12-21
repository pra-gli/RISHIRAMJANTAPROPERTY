import { BadRequestException, type INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { type App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/database/prisma/prisma.service.js';
import { GisService } from '../src/gis/gis.service.js';

const REQUIRED_E2E_DATABASE = 'rishi_property_mig_test' as const;

function resolveExpectedE2EDatabase(): typeof REQUIRED_E2E_DATABASE {
  const configured = process.env.E2E_EXPECTED_DATABASE?.trim();
  if (
    configured !== undefined &&
    configured !== '' &&
    configured !== REQUIRED_E2E_DATABASE
  ) {
    throw new Error(
      `ABORTING E2E TEST: E2E_EXPECTED_DATABASE must be "${REQUIRED_E2E_DATABASE}", got "${configured}".`,
    );
  }
  return REQUIRED_E2E_DATABASE;
}

describe('Rishi Ram Janta Property API (e2e + PostgreSQL/PostGIS on rishi_property_mig_test)', () => {
  let app: INestApplication<App>;
  let gisService: GisService;

  beforeAll(async () => {
    const expectedDatabase = resolveExpectedE2EDatabase();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    const prisma = app.get(PrismaService);
    const dbMeta = await prisma.verifyDatabaseConnection();
    if (dbMeta.database_name !== expectedDatabase) {
      await app.close();
      throw new Error(
        `ABORTING E2E TEST: expected database "${expectedDatabase}", got "${dbMeta.database_name}".`,
      );
    }

    gisService = moduleFixture.get(GisService);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('GET /api/v1/health returns API metadata', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);

    const body = response.body as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.application).toBe('Rishi Ram Janta Property API');
    expect(body.version).toBe('0.1.0');
    expect(typeof body.environment).toBe('string');
    expect(typeof body.timestamp).toBe('string');
  });

  it('GET /api/v1/health/database verifies PostgreSQL 17 and PostGIS 3.7 without exposing secrets', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health/database')
      .expect(200);

    const expectedDatabase = resolveExpectedE2EDatabase();
    const body = response.body as Record<string, unknown>;
    expect(body.status).toBe('up');
    expect(body.database).toBe(expectedDatabase);
    expect(body.database).not.toBe('rishi_property');
    expect(String(body.postgresqlVersion)).toContain('PostgreSQL 17');
    expect(String(body.postgisVersion)).toContain('3.7');
    expect(typeof body.timestamp).toBe('string');

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('rrjp_app');
    expect(serialized).not.toContain('postgresql://');
  });

  it('returns safe structured 404 JSON on unknown routes', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/does-not-exist')
      .expect(404);

    const body = response.body as Record<string, unknown>;
    expect(body.statusCode).toBe(404);
    expect(typeof body.timestamp).toBe('string');
    expect(body.path).toBe('/api/v1/does-not-exist');
  });

  it('GisService executes parameterized PostGIS point, distance, and polygon queries', async () => {
    const versionInfo = await gisService.getPostGisVersion();
    expect(versionInfo.version).toContain('3.7');
    expect(versionInfo.fullVersion).toContain('POSTGIS="3.7.0');

    const point = await gisService.buildPoint({
      longitude: 85.324,
      latitude: 27.7172,
    });
    expect(point.srid).toBe(4326);
    expect(point.wkt).toBe('POINT(85.324 27.7172)');
    expect(JSON.parse(point.geoJson)).toMatchObject({
      type: 'Point',
      coordinates: [85.324, 27.7172],
    });

    const distance = await gisService.calculateDistanceMeters(
      { longitude: 85.324, latitude: 27.7172 },
      { longitude: 85.334, latitude: 27.7272 },
    );
    expect(distance.distanceMeters).toBeGreaterThan(1000);
    expect(distance.distanceMeters).toBeLessThan(2000);

    const sampleSquareWkt =
      'POLYGON((85.30 27.70, 85.35 27.70, 85.35 27.75, 85.30 27.75, 85.30 27.70))';
    const polygon = await gisService.inspectPolygonWkt(sampleSquareWkt);
    expect(polygon.isValid).toBe(true);
    expect(polygon.srid).toBe(4326);
    expect(polygon.areaSqMeters).toBeGreaterThan(0);

    const inside = await gisService.isPointInsidePolygon(
      { longitude: 85.324, latitude: 27.7172 },
      sampleSquareWkt,
    );
    const outside = await gisService.isPointInsidePolygon(
      { longitude: 80.2, latitude: 28.95 },
      sampleSquareWkt,
    );
    expect(inside).toBe(true);
    expect(outside).toBe(false);

    await expect(
      gisService.buildPoint({ longitude: 200, latitude: 27.7172 }),
    ).rejects.toThrow(BadRequestException);
  });
});
