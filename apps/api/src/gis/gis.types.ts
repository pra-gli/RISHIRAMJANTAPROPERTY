export const DEFAULT_SRID = 4326;

export interface GeoPointInput {
  longitude: number;
  latitude: number;
  srid?: number;
}

export interface GeoPointResult {
  srid: number;
  wkt: string;
  geoJson: string;
}

export interface GeoPolygonValidationResult {
  isValid: boolean;
  srid: number;
  areaSqMeters: number;
  wkt: string;
}

export interface GeoDistanceResult {
  distanceMeters: number;
}

export interface PostGisVersionInfo {
  version: string;
  fullVersion: string;
}
