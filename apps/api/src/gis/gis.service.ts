import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma/prisma.service.js';
import {
  DEFAULT_SRID,
  type GeoDistanceResult,
  type GeoPointInput,
  type GeoPointResult,
  type GeoPolygonValidationResult,
  type PostGisVersionInfo,
} from './gis.types.js';

interface PointQueryRow {
  wkt: string;
  geojson: string;
}

interface PolygonQueryRow {
  is_valid: boolean;
  area_sq_meters: number | null;
  normalized_wkt: string | null;
}

interface ContainsQueryRow {
  is_contained: boolean;
}

interface DistanceQueryRow {
  distance_meters: number;
}

interface PostGisVersionRow {
  version: string;
  full_version: string;
}

/**
 * Encapsulates PostGIS spatial operations separately from standard Prisma CRUD.
 * All spatial queries use parameterized SQL and default to WGS 84 (SRID 4326).
 */
@Injectable()
export class GisService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  validateCoordinates(longitude: number, latitude: number): void {
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      throw new BadRequestException(
        'Longitude must be a finite number between -180 and 180.',
      );
    }

    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      throw new BadRequestException(
        'Latitude must be a finite number between -90 and 90.',
      );
    }
  }

  validateSrid(srid: number): void {
    if (!Number.isInteger(srid) || srid <= 0) {
      throw new BadRequestException('SRID must be a positive integer.');
    }
  }

  async getPostGisVersion(): Promise<PostGisVersionInfo> {
    const rows = await this.prisma.$queryRaw<PostGisVersionRow[]>`
      SELECT
        PostGIS_Version() AS version,
        PostGIS_Full_Version() AS full_version
    `;

    const row = rows[0];
    if (!row) {
      throw new Error('PostGIS version query returned no rows.');
    }

    return {
      version: row.version,
      fullVersion: row.full_version,
    };
  }

  async buildPoint(input: GeoPointInput): Promise<GeoPointResult> {
    const srid = input.srid ?? DEFAULT_SRID;
    this.validateCoordinates(input.longitude, input.latitude);
    this.validateSrid(srid);

    const rows = await this.prisma.$queryRaw<PointQueryRow[]>`
      SELECT
        ST_AsText(
          ST_SetSRID(
            ST_MakePoint(${input.longitude}::double precision, ${input.latitude}::double precision),
            ${srid}::integer
          )
        ) AS wkt,
        ST_AsGeoJSON(
          ST_SetSRID(
            ST_MakePoint(${input.longitude}::double precision, ${input.latitude}::double precision),
            ${srid}::integer
          )
        ) AS geojson
    `;

    const row = rows[0];
    if (!row) {
      throw new Error('Point geometry query returned no rows.');
    }

    return {
      srid,
      wkt: row.wkt,
      geoJson: row.geojson,
    };
  }

  async calculateDistanceMeters(
    from: GeoPointInput,
    to: GeoPointInput,
  ): Promise<GeoDistanceResult> {
    this.validateCoordinates(from.longitude, from.latitude);
    this.validateCoordinates(to.longitude, to.latitude);

    const fromSrid = from.srid ?? DEFAULT_SRID;
    const toSrid = to.srid ?? DEFAULT_SRID;
    this.validateSrid(fromSrid);
    this.validateSrid(toSrid);

    const rows = await this.prisma.$queryRaw<DistanceQueryRow[]>`
      SELECT
        ST_Distance(
          ST_Transform(
            ST_SetSRID(
              ST_MakePoint(${from.longitude}::double precision, ${from.latitude}::double precision),
              ${fromSrid}::integer
            ),
            4326
          )::geography,
          ST_Transform(
            ST_SetSRID(
              ST_MakePoint(${to.longitude}::double precision, ${to.latitude}::double precision),
              ${toSrid}::integer
            ),
            4326
          )::geography
        ) AS distance_meters
    `;

    const row = rows[0];
    if (!row) {
      throw new Error('Distance query returned no rows.');
    }

    return {
      distanceMeters: Number(row.distance_meters),
    };
  }

  async inspectPolygonWkt(
    polygonWkt: string,
    srid = DEFAULT_SRID,
  ): Promise<GeoPolygonValidationResult> {
    const trimmed = polygonWkt.trim();
    if (!trimmed) {
      throw new BadRequestException('Polygon WKT must not be empty.');
    }
    this.validateSrid(srid);

    const rows = await this.prisma.$queryRaw<PolygonQueryRow[]>`
      WITH geom AS (
        SELECT ST_GeomFromText(${trimmed}::text, ${srid}::integer) AS g
      )
      SELECT
        ST_IsValid(g) AS is_valid,
        CASE
          WHEN ST_IsValid(g) THEN ST_Area(ST_Transform(g, 4326)::geography)
          ELSE NULL
        END AS area_sq_meters,
        CASE
          WHEN ST_IsValid(g) THEN ST_AsText(g)
          ELSE NULL
        END AS normalized_wkt
      FROM geom
    `;

    const row = rows[0];
    if (
      !row ||
      !row.is_valid ||
      row.area_sq_meters === null ||
      !row.normalized_wkt
    ) {
      throw new BadRequestException('Invalid polygon geometry provided.');
    }

    return {
      isValid: row.is_valid,
      srid,
      areaSqMeters: Number(row.area_sq_meters),
      wkt: row.normalized_wkt,
    };
  }

  async isPointInsidePolygon(
    point: GeoPointInput,
    polygonWkt: string,
    polygonSrid = DEFAULT_SRID,
  ): Promise<boolean> {
    this.validateCoordinates(point.longitude, point.latitude);
    const pointSrid = point.srid ?? DEFAULT_SRID;
    this.validateSrid(pointSrid);
    this.validateSrid(polygonSrid);

    const trimmed = polygonWkt.trim();
    if (!trimmed) {
      throw new BadRequestException('Polygon WKT must not be empty.');
    }

    const rows = await this.prisma.$queryRaw<ContainsQueryRow[]>`
      SELECT
        ST_Contains(
          ST_Transform(ST_GeomFromText(${trimmed}::text, ${polygonSrid}::integer), 4326),
          ST_Transform(
            ST_SetSRID(
              ST_MakePoint(${point.longitude}::double precision, ${point.latitude}::double precision),
              ${pointSrid}::integer
            ),
            4326
          )
        ) AS is_contained
    `;

    return Boolean(rows[0]?.is_contained);
  }
}
