import { BadRequestException, Injectable } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import {
  MeasurementSystem,
  PriceUnit,
} from '../../../generated/prisma/enums.js';

export const MEASUREMENT_DECIMAL_PRECISION = 28;

/**
 * Isolated Decimal constructor configured to Stage 3.2 approved settings:
 * precision = 28, rounding = ROUND_HALF_UP, and high exponent thresholds so
 * fixed-point strings never serialize into scientific notation.
 */
export const PropertyDecimal = Decimal.clone({
  precision: MEASUREMENT_DECIMAL_PRECISION,
  rounding: Decimal.ROUND_HALF_UP,
  toExpPos: 100,
  toExpNeg: -100,
});

export type PropertyDecimalInstance = InstanceType<typeof PropertyDecimal>;

export const SQ_FT_PER_ROPANI = new PropertyDecimal('5476');
export const SQ_FT_PER_AANA = new PropertyDecimal('342.25');
export const SQ_FT_PER_PAISA = new PropertyDecimal('85.5625');
export const SQ_FT_PER_DAAM = new PropertyDecimal('21.390625');
export const SQ_FT_PER_BIGHA = new PropertyDecimal('72900');
export const SQ_FT_PER_KATTHA = new PropertyDecimal('3645');
export const SQ_FT_PER_DHUR = new PropertyDecimal('182.25');
export const SQ_METERS_PER_SQ_FOOT = new PropertyDecimal('0.09290304');

const POSTGRES_MAX_INTEGER = 2_147_483_647;
const STRICT_DECIMAL_STRING_REGEX = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;

export const COLUMN_DECIMAL_LIMITS = {
  aana: { maxPrecision: 6, maxScale: 2 },
  paisa: { maxPrecision: 6, maxScale: 2 },
  daam: { maxPrecision: 6, maxScale: 2 },
  kattha: { maxPrecision: 6, maxScale: 2 },
  dhur: { maxPrecision: 6, maxScale: 2 },
  enteredAreaValue: { maxPrecision: 18, maxScale: 4 },
  derivedAreaSqFeet: { maxPrecision: 18, maxScale: 4 },
  canonicalAreaSqMeters: { maxPrecision: 18, maxScale: 6 },
  builtUpAreaSqFeet: { maxPrecision: 18, maxScale: 4 },
  builtUpAreaSqMeters: { maxPrecision: 18, maxScale: 6 },
  carpetAreaSqFeet: { maxPrecision: 18, maxScale: 4 },
  askingPriceNpr: { maxPrecision: 16, maxScale: 2 },
  securityDepositNpr: { maxPrecision: 16, maxScale: 2 },
  roadWidthFeet: { maxPrecision: 6, maxScale: 2 },
} as const;

const LAND_ONLY_PRICE_UNITS = new Set<PriceUnit>([
  PriceUnit.PER_ROPANI,
  PriceUnit.PER_AANA,
  PriceUnit.PER_BIGHA,
  PriceUnit.PER_KATTHA,
]);

const NON_AREA_PRICE_UNITS = new Set<PriceUnit>([
  PriceUnit.TOTAL,
  PriceUnit.PER_MONTH,
  PriceUnit.PER_YEAR,
  PriceUnit.PER_TERM,
]);

export type SearchAreaUnit =
  | 'ROPANI'
  | 'AANA'
  | 'PAISA'
  | 'DAAM'
  | 'BIGHA'
  | 'KATTHA'
  | 'DHUR'
  | 'SQ_FT'
  | 'SQ_METER';

const SEARCH_AREA_UNIT_TO_SQ_FT: Record<
  Exclude<SearchAreaUnit, 'SQ_METER'>,
  PropertyDecimalInstance
> = {
  ROPANI: SQ_FT_PER_ROPANI,
  AANA: SQ_FT_PER_AANA,
  PAISA: SQ_FT_PER_PAISA,
  DAAM: SQ_FT_PER_DAAM,
  BIGHA: SQ_FT_PER_BIGHA,
  KATTHA: SQ_FT_PER_KATTHA,
  DHUR: SQ_FT_PER_DHUR,
  SQ_FT: new PropertyDecimal('1'),
};

export interface DecimalValidationOptions {
  maxPrecision: number;
  maxScale: number;
  min?: string;
  exclusiveMin?: string;
  exclusiveMax?: string;
}

export interface LandParcelMeasurementInput {
  measurementSystem: MeasurementSystem;
  ropani?: number | string | null;
  aana?: string | null;
  paisa?: string | null;
  daam?: string | null;
  bigha?: number | string | null;
  kattha?: string | null;
  dhur?: string | null;
  enteredAreaValue?: string | null;
}

export interface LandParcelMeasurementResult {
  measurementSystem: MeasurementSystem;
  ropani: number | null;
  aana: string | null;
  paisa: string | null;
  daam: string | null;
  bigha: number | null;
  kattha: string | null;
  dhur: string | null;
  enteredAreaValue: string | null;
  derivedAreaSqFeet: string;
  canonicalAreaSqMeters: string;
}

export interface FractionalTraditionalConversionInput {
  measurementSystem:
    | typeof MeasurementSystem.ROPANI_SYSTEM
    | typeof MeasurementSystem.BIGHA_SYSTEM;
  ropani?: string | null;
  aana?: string | null;
  paisa?: string | null;
  daam?: string | null;
  bigha?: string | null;
  kattha?: string | null;
  dhur?: string | null;
}

export interface FractionalTraditionalConversionResult {
  measurementSystem:
    | typeof MeasurementSystem.ROPANI_SYSTEM
    | typeof MeasurementSystem.BIGHA_SYSTEM;
  exactAreaSqFeet: string;
  exactAreaSqMeters: string;
  derivedAreaSqFeet: string;
  canonicalAreaSqMeters: string;
}

export interface PropertyAreaAggregateInput {
  requiresLandMeasurement: boolean;
  requiresBuiltUpMeasurement: boolean;
  parcels: ReadonlyArray<{
    measurementSystem: MeasurementSystem;
    ropani?: number | null;
    aana?: string | null;
    paisa?: string | null;
    daam?: string | null;
    bigha?: number | null;
    kattha?: string | null;
    dhur?: string | null;
    enteredAreaValue?: string | null;
    canonicalAreaSqMeters: string;
    derivedAreaSqFeet: string;
  }>;
  builtUpAreaSqFeet?: string | null;
  carpetAreaSqFeet?: string | null;
}

export interface PropertyAreaAggregateResult {
  canonicalAreaSqMeters: string;
  derivedAreaSqFeet: string;
  builtUpAreaSqFeet: string | null;
  builtUpAreaSqMeters: string | null;
  carpetAreaSqFeet: string | null;
  areaDisplaySummary: string;
}

@Injectable()
export class LandMeasurementService {
  /**
   * Parses a strict decimal string without converting through JS IEEE-754 Number,
   * validating sign, scale, and integer digit capacity against PostgreSQL DECIMAL(P, S).
   */
  parseDecimalString(
    raw: unknown,
    fieldName: string,
    options: DecimalValidationOptions,
  ): PropertyDecimalInstance {
    if (typeof raw !== 'string') {
      throw new BadRequestException(
        `${fieldName} must be provided as a decimal string.`,
      );
    }

    const trimmed = raw.trim();
    if (!trimmed || !STRICT_DECIMAL_STRING_REGEX.test(trimmed)) {
      throw new BadRequestException(
        `${fieldName} must be a valid non-scientific decimal string.`,
      );
    }

    let dec: PropertyDecimalInstance;
    try {
      dec = new PropertyDecimal(trimmed);
    } catch {
      throw new BadRequestException(`${fieldName} is not a valid decimal.`);
    }

    if (!dec.isFinite()) {
      throw new BadRequestException(`${fieldName} must be finite.`);
    }

    if (trimmed.startsWith('-') && dec.isZero()) {
      throw new BadRequestException(`${fieldName} cannot be negative zero.`);
    }

    if (dec.isZero()) {
      dec = new PropertyDecimal('0');
    }

    const rawScale = this.countRawDecimalPlaces(trimmed);
    if (rawScale > options.maxScale) {
      throw new BadRequestException(
        `${fieldName} exceeds maximum allowed scale of ${options.maxScale} decimal places.`,
      );
    }

    this.assertFitsDecimalColumn(
      dec,
      fieldName,
      options.maxPrecision,
      options.maxScale,
    );

    if (options.min !== undefined && dec.lt(new PropertyDecimal(options.min))) {
      throw new BadRequestException(
        `${fieldName} must be greater than or equal to ${options.min}.`,
      );
    }

    if (
      options.exclusiveMin !== undefined &&
      dec.lte(new PropertyDecimal(options.exclusiveMin))
    ) {
      throw new BadRequestException(
        `${fieldName} must be greater than ${options.exclusiveMin}.`,
      );
    }

    if (
      options.exclusiveMax !== undefined &&
      dec.gte(new PropertyDecimal(options.exclusiveMax))
    ) {
      throw new BadRequestException(
        `${fieldName} must be less than ${options.exclusiveMax}.`,
      );
    }

    return dec;
  }

  /**
   * Converts a search land-area filter value and unit into canonical square metres
   * rounded to 6 decimal places using PropertyDecimal (precision 28, ROUND_HALF_UP).
   */
  convertFilterAreaToCanonicalSqMeters(
    rawValue: string,
    unit: SearchAreaUnit,
    fieldName = 'landArea',
  ): string {
    const parsed = this.parseDecimalString(rawValue, fieldName, {
      maxPrecision: 18,
      maxScale: 4,
      min: '0',
    });

    if (unit === 'SQ_METER') {
      return parsed.toFixed(
        COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
      );
    }

    const factorSqFt = SEARCH_AREA_UNIT_TO_SQ_FT[unit];
    if (!factorSqFt) {
      throw new BadRequestException(
        `Unsupported land area unit "${String(unit)}".`,
      );
    }

    const sqMeters = parsed.mul(factorSqFt).mul(SQ_METERS_PER_SQ_FOOT);
    return sqMeters.toFixed(
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
    );
  }

  /**
   * Validates monetary decimal strings against DECIMAL(16, 2) without IEEE-754 conversion.
   */
  validateMonetaryDecimal(
    raw: unknown,
    fieldName: string,
    allowZero = false,
  ): string {
    const dec = this.parseDecimalString(raw, fieldName, {
      ...COLUMN_DECIMAL_LIMITS.askingPriceNpr,
      ...(allowZero ? { min: '0' } : { exclusiveMin: '0' }),
    });
    return dec.toFixed(COLUMN_DECIMAL_LIMITS.askingPriceNpr.maxScale);
  }

  /**
   * Validates road width decimal strings against DECIMAL(6, 2).
   */
  validateRoadWidthFeet(raw: unknown): string {
    const dec = this.parseDecimalString(raw, 'roadWidthFeet', {
      ...COLUMN_DECIMAL_LIMITS.roadWidthFeet,
      min: '0',
    });
    return dec.toFixed(COLUMN_DECIMAL_LIMITS.roadWidthFeet.maxScale);
  }

  /**
   * Pure Decimal conversion for fractional traditional Nepal land sub-units
   * (supporting fractional Ropani, Aana, Paisa, Daam, Bigha, Kattha, and Dhur).
   */
  convertFractionalTraditionalUnits(
    input: FractionalTraditionalConversionInput,
  ): FractionalTraditionalConversionResult {
    let totalSqFt: PropertyDecimalInstance;

    if (input.measurementSystem === MeasurementSystem.ROPANI_SYSTEM) {
      const ropani = this.parseOptionalDecimalComponent(
        input.ropani,
        'ropani',
        12,
        6,
      );
      const aana = this.parseOptionalDecimalComponent(
        input.aana,
        'aana',
        12,
        6,
      );
      const paisa = this.parseOptionalDecimalComponent(
        input.paisa,
        'paisa',
        12,
        6,
      );
      const daam = this.parseOptionalDecimalComponent(
        input.daam,
        'daam',
        12,
        6,
      );

      totalSqFt = ropani
        .mul(SQ_FT_PER_ROPANI)
        .plus(aana.mul(SQ_FT_PER_AANA))
        .plus(paisa.mul(SQ_FT_PER_PAISA))
        .plus(daam.mul(SQ_FT_PER_DAAM));
    } else if (input.measurementSystem === MeasurementSystem.BIGHA_SYSTEM) {
      const bigha = this.parseOptionalDecimalComponent(
        input.bigha,
        'bigha',
        12,
        6,
      );
      const kattha = this.parseOptionalDecimalComponent(
        input.kattha,
        'kattha',
        12,
        6,
      );
      const dhur = this.parseOptionalDecimalComponent(
        input.dhur,
        'dhur',
        12,
        6,
      );

      totalSqFt = bigha
        .mul(SQ_FT_PER_BIGHA)
        .plus(kattha.mul(SQ_FT_PER_KATTHA))
        .plus(dhur.mul(SQ_FT_PER_DHUR));
    } else {
      throw new BadRequestException(
        'Traditional conversion requires ROPANI_SYSTEM or BIGHA_SYSTEM.',
      );
    }

    if (totalSqFt.lte(0)) {
      throw new BadRequestException(
        'Total land parcel area must be greater than zero.',
      );
    }

    const totalSqMeters = totalSqFt.mul(SQ_METERS_PER_SQ_FOOT);
    const derivedSqFt = totalSqFt.toDecimalPlaces(
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
      Decimal.ROUND_HALF_UP,
    );
    const canonicalSqM = totalSqMeters.toDecimalPlaces(
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
      Decimal.ROUND_HALF_UP,
    );

    this.assertFitsDecimalColumn(
      derivedSqFt,
      'derivedAreaSqFeet',
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxPrecision,
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
    );
    this.assertFitsDecimalColumn(
      canonicalSqM,
      'canonicalAreaSqMeters',
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxPrecision,
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
    );

    return {
      measurementSystem: input.measurementSystem,
      exactAreaSqFeet: totalSqFt.toString(),
      exactAreaSqMeters: totalSqMeters.toString(),
      derivedAreaSqFeet: derivedSqFt.toFixed(
        COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
      ),
      canonicalAreaSqMeters: canonicalSqM.toFixed(
        COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
      ),
    };
  }

  /**
   * Validates LandParcel inputs strictly against the committed Prisma/PostgreSQL column types
   * and CHECK matrix, then computes derived sq ft (18,4) and canonical sq m (18,6).
   */
  calculateParcelMeasurement(
    input: LandParcelMeasurementInput,
  ): LandParcelMeasurementResult {
    switch (input.measurementSystem) {
      case MeasurementSystem.ROPANI_SYSTEM:
        return this.calculateRopaniParcel(input);
      case MeasurementSystem.BIGHA_SYSTEM:
        return this.calculateBighaParcel(input);
      case MeasurementSystem.SQ_FT:
        return this.calculateSqFtParcel(input);
      case MeasurementSystem.SQ_METER:
        return this.calculateSqMeterParcel(input);
      default:
        throw new BadRequestException(
          `Unsupported measurement system: ${String(input.measurementSystem)}.`,
        );
    }
  }

  computeBuiltUpAreaSqMeters(builtUpAreaSqFeetRaw: string): {
    builtUpAreaSqFeet: string;
    builtUpAreaSqMeters: string;
  } {
    const sqFt = this.parseDecimalString(
      builtUpAreaSqFeetRaw,
      'builtUpAreaSqFeet',
      {
        ...COLUMN_DECIMAL_LIMITS.builtUpAreaSqFeet,
        exclusiveMin: '0',
      },
    );
    const sqMeters = sqFt
      .mul(SQ_METERS_PER_SQ_FOOT)
      .toDecimalPlaces(
        COLUMN_DECIMAL_LIMITS.builtUpAreaSqMeters.maxScale,
        Decimal.ROUND_HALF_UP,
      );

    this.assertFitsDecimalColumn(
      sqMeters,
      'builtUpAreaSqMeters',
      COLUMN_DECIMAL_LIMITS.builtUpAreaSqMeters.maxPrecision,
      COLUMN_DECIMAL_LIMITS.builtUpAreaSqMeters.maxScale,
    );

    return {
      builtUpAreaSqFeet: sqFt.toFixed(
        COLUMN_DECIMAL_LIMITS.builtUpAreaSqFeet.maxScale,
      ),
      builtUpAreaSqMeters: sqMeters.toFixed(
        COLUMN_DECIMAL_LIMITS.builtUpAreaSqMeters.maxScale,
      ),
    };
  }

  computeCarpetAreaSqMeters(carpetAreaSqFeetRaw: string): {
    carpetAreaSqFeet: string;
    carpetAreaSqMeters: string;
  } {
    const sqFt = this.parseDecimalString(
      carpetAreaSqFeetRaw,
      'carpetAreaSqFeet',
      {
        ...COLUMN_DECIMAL_LIMITS.carpetAreaSqFeet,
        exclusiveMin: '0',
      },
    );
    const sqMeters = sqFt
      .mul(SQ_METERS_PER_SQ_FOOT)
      .toDecimalPlaces(
        COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
        Decimal.ROUND_HALF_UP,
      );

    this.assertFitsDecimalColumn(
      sqMeters,
      'canonicalAreaSqMeters',
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxPrecision,
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
    );

    return {
      carpetAreaSqFeet: sqFt.toFixed(
        COLUMN_DECIMAL_LIMITS.carpetAreaSqFeet.maxScale,
      ),
      carpetAreaSqMeters: sqMeters.toFixed(
        COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
      ),
    };
  }

  /**
   * Computes authoritative Property aggregate measurements according to the PropertyType matrix,
   * never double-counting land parcel area and built-up/carpet area.
   */
  computePropertyAreaSummary(
    input: PropertyAreaAggregateInput,
  ): PropertyAreaAggregateResult {
    const isUnitOnly =
      !input.requiresLandMeasurement && input.requiresBuiltUpMeasurement;

    if (isUnitOnly && input.parcels.length > 0) {
      throw new BadRequestException(
        'Land parcels are not permitted for unit-only property types.',
      );
    }

    const builtUp =
      input.builtUpAreaSqFeet !== undefined && input.builtUpAreaSqFeet !== null
        ? this.computeBuiltUpAreaSqMeters(input.builtUpAreaSqFeet)
        : null;

    const carpet =
      input.carpetAreaSqFeet !== undefined && input.carpetAreaSqFeet !== null
        ? this.computeCarpetAreaSqMeters(input.carpetAreaSqFeet)
        : null;

    let canonicalSqM = new PropertyDecimal('0');
    let derivedSqFt = new PropertyDecimal('0');

    if (input.requiresLandMeasurement) {
      // Both (true, false) and (true, true) derive canonical land area strictly from parcels.
      for (const parcel of input.parcels) {
        const parcelSqM = this.parseDecimalString(
          parcel.canonicalAreaSqMeters,
          'parcel.canonicalAreaSqMeters',
          {
            ...COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters,
            exclusiveMin: '0',
          },
        );
        const parcelSqFt = this.parseDecimalString(
          parcel.derivedAreaSqFeet,
          'parcel.derivedAreaSqFeet',
          {
            ...COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet,
            exclusiveMin: '0',
          },
        );
        canonicalSqM = canonicalSqM.plus(parcelSqM);
        derivedSqFt = derivedSqFt.plus(parcelSqFt);
      }
    } else if (isUnitOnly) {
      if (builtUp) {
        canonicalSqM = new PropertyDecimal(builtUp.builtUpAreaSqMeters);
        derivedSqFt = new PropertyDecimal(builtUp.builtUpAreaSqFeet);
      } else if (carpet) {
        canonicalSqM = new PropertyDecimal(carpet.carpetAreaSqMeters);
        derivedSqFt = new PropertyDecimal(carpet.carpetAreaSqFeet);
      }
    } else {
      // (false, false): optional land parcels take precedence, else optional structure, never summed.
      if (input.parcels.length > 0) {
        for (const parcel of input.parcels) {
          const parcelSqM = this.parseDecimalString(
            parcel.canonicalAreaSqMeters,
            'parcel.canonicalAreaSqMeters',
            {
              ...COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters,
              exclusiveMin: '0',
            },
          );
          const parcelSqFt = this.parseDecimalString(
            parcel.derivedAreaSqFeet,
            'parcel.derivedAreaSqFeet',
            {
              ...COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet,
              exclusiveMin: '0',
            },
          );
          canonicalSqM = canonicalSqM.plus(parcelSqM);
          derivedSqFt = derivedSqFt.plus(parcelSqFt);
        }
      } else if (builtUp) {
        canonicalSqM = new PropertyDecimal(builtUp.builtUpAreaSqMeters);
        derivedSqFt = new PropertyDecimal(builtUp.builtUpAreaSqFeet);
      } else if (carpet) {
        canonicalSqM = new PropertyDecimal(carpet.carpetAreaSqMeters);
        derivedSqFt = new PropertyDecimal(carpet.carpetAreaSqFeet);
      }
    }

    const roundedCanonical = canonicalSqM.toDecimalPlaces(
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
      Decimal.ROUND_HALF_UP,
    );
    const roundedDerived = derivedSqFt.toDecimalPlaces(
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
      Decimal.ROUND_HALF_UP,
    );

    this.assertFitsDecimalColumn(
      roundedCanonical,
      'canonicalAreaSqMeters',
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxPrecision,
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
    );
    this.assertFitsDecimalColumn(
      roundedDerived,
      'derivedAreaSqFeet',
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxPrecision,
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
    );

    const canonicalStr = roundedCanonical.toFixed(
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
    );
    const derivedStr = roundedDerived.toFixed(
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
    );

    return {
      canonicalAreaSqMeters: canonicalStr,
      derivedAreaSqFeet: derivedStr,
      builtUpAreaSqFeet: builtUp?.builtUpAreaSqFeet ?? null,
      builtUpAreaSqMeters: builtUp?.builtUpAreaSqMeters ?? null,
      carpetAreaSqFeet: carpet?.carpetAreaSqFeet ?? null,
      areaDisplaySummary: this.formatAreaDisplaySummary(
        input.parcels,
        canonicalStr,
        derivedStr,
        builtUp?.builtUpAreaSqFeet ?? carpet?.carpetAreaSqFeet ?? null,
      ),
    };
  }

  validatePriceUnitCompatibility(params: {
    requiresLandMeasurement: boolean;
    requiresBuiltUpMeasurement: boolean;
    canonicalAreaSqMeters: string;
    priceUnit: PriceUnit;
  }): void {
    const isUnitOnly =
      !params.requiresLandMeasurement && params.requiresBuiltUpMeasurement;

    if (isUnitOnly && LAND_ONLY_PRICE_UNITS.has(params.priceUnit)) {
      throw new BadRequestException(
        `Price unit ${params.priceUnit} is not permitted for unit-only property types.`,
      );
    }

    const area = this.parseDecimalString(
      params.canonicalAreaSqMeters,
      'canonicalAreaSqMeters',
      {
        ...COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters,
        min: '0',
      },
    );

    if (area.isZero() && !NON_AREA_PRICE_UNITS.has(params.priceUnit)) {
      throw new BadRequestException(
        `Price unit ${params.priceUnit} requires positive canonical area.`,
      );
    }
  }

  private calculateRopaniParcel(
    input: LandParcelMeasurementInput,
  ): LandParcelMeasurementResult {
    this.assertNullFields(input, [
      'bigha',
      'kattha',
      'dhur',
      'enteredAreaValue',
    ]);

    const ropani = this.parseStrictNonNegativeInt(
      input.ropani,
      'ropani',
      POSTGRES_MAX_INTEGER,
    );
    const aanaDec = this.parseDecimalString(input.aana, 'aana', {
      ...COLUMN_DECIMAL_LIMITS.aana,
      min: '0',
      exclusiveMax: '16',
    });
    const paisaDec = this.parseDecimalString(input.paisa, 'paisa', {
      ...COLUMN_DECIMAL_LIMITS.paisa,
      min: '0',
      exclusiveMax: '4',
    });
    const daamDec = this.parseDecimalString(input.daam, 'daam', {
      ...COLUMN_DECIMAL_LIMITS.daam,
      min: '0',
      exclusiveMax: '4',
    });

    const totalSqFt = new PropertyDecimal(ropani)
      .mul(SQ_FT_PER_ROPANI)
      .plus(aanaDec.mul(SQ_FT_PER_AANA))
      .plus(paisaDec.mul(SQ_FT_PER_PAISA))
      .plus(daamDec.mul(SQ_FT_PER_DAAM));

    if (totalSqFt.lte(0)) {
      throw new BadRequestException(
        'Ropani parcel total area must be greater than zero.',
      );
    }

    const { derivedAreaSqFeet, canonicalAreaSqMeters } =
      this.roundAndValidateParcelAreas(totalSqFt);

    return {
      measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
      ropani,
      aana: aanaDec.toFixed(COLUMN_DECIMAL_LIMITS.aana.maxScale),
      paisa: paisaDec.toFixed(COLUMN_DECIMAL_LIMITS.paisa.maxScale),
      daam: daamDec.toFixed(COLUMN_DECIMAL_LIMITS.daam.maxScale),
      bigha: null,
      kattha: null,
      dhur: null,
      enteredAreaValue: null,
      derivedAreaSqFeet,
      canonicalAreaSqMeters,
    };
  }

  private calculateBighaParcel(
    input: LandParcelMeasurementInput,
  ): LandParcelMeasurementResult {
    this.assertNullFields(input, [
      'ropani',
      'aana',
      'paisa',
      'daam',
      'enteredAreaValue',
    ]);

    const bigha = this.parseStrictNonNegativeInt(
      input.bigha,
      'bigha',
      POSTGRES_MAX_INTEGER,
    );
    const katthaDec = this.parseDecimalString(input.kattha, 'kattha', {
      ...COLUMN_DECIMAL_LIMITS.kattha,
      min: '0',
      exclusiveMax: '20',
    });
    const dhurDec = this.parseDecimalString(input.dhur, 'dhur', {
      ...COLUMN_DECIMAL_LIMITS.dhur,
      min: '0',
      exclusiveMax: '20',
    });

    const totalSqFt = new PropertyDecimal(bigha)
      .mul(SQ_FT_PER_BIGHA)
      .plus(katthaDec.mul(SQ_FT_PER_KATTHA))
      .plus(dhurDec.mul(SQ_FT_PER_DHUR));

    if (totalSqFt.lte(0)) {
      throw new BadRequestException(
        'Bigha parcel total area must be greater than zero.',
      );
    }

    const { derivedAreaSqFeet, canonicalAreaSqMeters } =
      this.roundAndValidateParcelAreas(totalSqFt);

    return {
      measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
      ropani: null,
      aana: null,
      paisa: null,
      daam: null,
      bigha,
      kattha: katthaDec.toFixed(COLUMN_DECIMAL_LIMITS.kattha.maxScale),
      dhur: dhurDec.toFixed(COLUMN_DECIMAL_LIMITS.dhur.maxScale),
      enteredAreaValue: null,
      derivedAreaSqFeet,
      canonicalAreaSqMeters,
    };
  }

  private calculateSqFtParcel(
    input: LandParcelMeasurementInput,
  ): LandParcelMeasurementResult {
    this.assertNullFields(input, [
      'ropani',
      'aana',
      'paisa',
      'daam',
      'bigha',
      'kattha',
      'dhur',
    ]);

    const enteredSqFt = this.parseDecimalString(
      input.enteredAreaValue,
      'enteredAreaValue',
      {
        ...COLUMN_DECIMAL_LIMITS.enteredAreaValue,
        exclusiveMin: '0',
      },
    );

    const { derivedAreaSqFeet, canonicalAreaSqMeters } =
      this.roundAndValidateParcelAreas(enteredSqFt);

    return {
      measurementSystem: MeasurementSystem.SQ_FT,
      ropani: null,
      aana: null,
      paisa: null,
      daam: null,
      bigha: null,
      kattha: null,
      dhur: null,
      enteredAreaValue: enteredSqFt.toFixed(
        COLUMN_DECIMAL_LIMITS.enteredAreaValue.maxScale,
      ),
      derivedAreaSqFeet,
      canonicalAreaSqMeters,
    };
  }

  private calculateSqMeterParcel(
    input: LandParcelMeasurementInput,
  ): LandParcelMeasurementResult {
    this.assertNullFields(input, [
      'ropani',
      'aana',
      'paisa',
      'daam',
      'bigha',
      'kattha',
      'dhur',
    ]);

    const enteredSqMeters = this.parseDecimalString(
      input.enteredAreaValue,
      'enteredAreaValue',
      {
        ...COLUMN_DECIMAL_LIMITS.enteredAreaValue,
        exclusiveMin: '0',
      },
    );

    const canonicalSqM = enteredSqMeters.toDecimalPlaces(
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
      Decimal.ROUND_HALF_UP,
    );
    const derivedSqFt = enteredSqMeters
      .div(SQ_METERS_PER_SQ_FOOT)
      .toDecimalPlaces(
        COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
        Decimal.ROUND_HALF_UP,
      );

    this.assertFitsDecimalColumn(
      derivedSqFt,
      'derivedAreaSqFeet',
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxPrecision,
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
    );
    this.assertFitsDecimalColumn(
      canonicalSqM,
      'canonicalAreaSqMeters',
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxPrecision,
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
    );

    return {
      measurementSystem: MeasurementSystem.SQ_METER,
      ropani: null,
      aana: null,
      paisa: null,
      daam: null,
      bigha: null,
      kattha: null,
      dhur: null,
      enteredAreaValue: enteredSqMeters.toFixed(
        COLUMN_DECIMAL_LIMITS.enteredAreaValue.maxScale,
      ),
      derivedAreaSqFeet: derivedSqFt.toFixed(
        COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
      ),
      canonicalAreaSqMeters: canonicalSqM.toFixed(
        COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
      ),
    };
  }

  private roundAndValidateParcelAreas(totalSqFt: PropertyDecimalInstance): {
    derivedAreaSqFeet: string;
    canonicalAreaSqMeters: string;
  } {
    const derivedSqFt = totalSqFt.toDecimalPlaces(
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
      Decimal.ROUND_HALF_UP,
    );
    const canonicalSqM = totalSqFt
      .mul(SQ_METERS_PER_SQ_FOOT)
      .toDecimalPlaces(
        COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
        Decimal.ROUND_HALF_UP,
      );

    this.assertFitsDecimalColumn(
      derivedSqFt,
      'derivedAreaSqFeet',
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxPrecision,
      COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
    );
    this.assertFitsDecimalColumn(
      canonicalSqM,
      'canonicalAreaSqMeters',
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxPrecision,
      COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
    );

    return {
      derivedAreaSqFeet: derivedSqFt.toFixed(
        COLUMN_DECIMAL_LIMITS.derivedAreaSqFeet.maxScale,
      ),
      canonicalAreaSqMeters: canonicalSqM.toFixed(
        COLUMN_DECIMAL_LIMITS.canonicalAreaSqMeters.maxScale,
      ),
    };
  }

  private parseOptionalDecimalComponent(
    raw: string | null | undefined,
    fieldName: string,
    maxPrecision: number,
    maxScale: number,
  ): PropertyDecimalInstance {
    if (raw === undefined || raw === null) {
      return new PropertyDecimal('0');
    }
    return this.parseDecimalString(raw, fieldName, {
      maxPrecision,
      maxScale,
      min: '0',
    });
  }

  private parseStrictNonNegativeInt(
    raw: unknown,
    fieldName: string,
    maxValue: number,
  ): number {
    let parsed: number;
    if (typeof raw === 'number') {
      if (!Number.isSafeInteger(raw)) {
        throw new BadRequestException(`${fieldName} must be an integer.`);
      }
      parsed = raw;
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!/^\d+$/.test(trimmed)) {
        throw new BadRequestException(
          `${fieldName} must be a non-negative integer without decimals.`,
        );
      }
      const asBigInt = BigInt(trimmed);
      if (asBigInt > BigInt(maxValue)) {
        throw new BadRequestException(
          `${fieldName} must be between 0 and ${maxValue}.`,
        );
      }
      parsed = Number(asBigInt);
    } else {
      throw new BadRequestException(
        `${fieldName} is required and must be an integer.`,
      );
    }

    if (parsed < 0 || parsed > maxValue) {
      throw new BadRequestException(
        `${fieldName} must be between 0 and ${maxValue}.`,
      );
    }

    return parsed;
  }

  private assertNullFields(
    input: LandParcelMeasurementInput,
    forbiddenFields: ReadonlyArray<keyof LandParcelMeasurementInput>,
  ): void {
    for (const field of forbiddenFields) {
      if (input[field] !== undefined && input[field] !== null) {
        throw new BadRequestException(
          `${field} must be null or omitted for measurement system ${input.measurementSystem}.`,
        );
      }
    }
  }

  private countRawDecimalPlaces(normalizedDecimal: string): number {
    const dotIndex = normalizedDecimal.indexOf('.');
    return dotIndex === -1 ? 0 : normalizedDecimal.length - dotIndex - 1;
  }

  private assertFitsDecimalColumn(
    dec: PropertyDecimalInstance,
    fieldName: string,
    maxPrecision: number,
    maxScale: number,
  ): void {
    const maxIntegerDigits = maxPrecision - maxScale;
    const rounded = dec.toDecimalPlaces(maxScale, Decimal.ROUND_HALF_UP);
    const integerDigits = rounded.abs().trunc().toFixed(0).length;

    if (integerDigits > maxIntegerDigits) {
      throw new BadRequestException(
        `${fieldName} overflows DECIMAL(${maxPrecision}, ${maxScale}) capacity.`,
      );
    }
  }

  private formatAreaDisplaySummary(
    parcels: PropertyAreaAggregateInput['parcels'],
    canonicalSqM: string,
    derivedSqFt: string,
    structureSqFt: string | null,
  ): string {
    if (parcels.length === 1) {
      const p = parcels[0];
      if (p.measurementSystem === MeasurementSystem.ROPANI_SYSTEM) {
        const raw = `${p.ropani ?? 0}-${p.aana ?? '0.00'}-${p.paisa ?? '0.00'}-${p.daam ?? '0.00'} (R-A-P-D) · ${canonicalSqM} sq m`;
        return raw.slice(0, 120);
      }
      if (p.measurementSystem === MeasurementSystem.BIGHA_SYSTEM) {
        const raw = `${p.bigha ?? 0}-${p.kattha ?? '0.00'}-${p.dhur ?? '0.00'} (B-K-D) · ${canonicalSqM} sq m`;
        return raw.slice(0, 120);
      }
      const raw = `${derivedSqFt} sq ft (${canonicalSqM} sq m)`;
      return raw.slice(0, 120);
    }

    if (parcels.length > 1) {
      const raw = `${parcels.length} parcels · ${derivedSqFt} sq ft (${canonicalSqM} sq m)`;
      return raw.slice(0, 120);
    }

    if (structureSqFt) {
      const raw = `${structureSqFt} sq ft (${canonicalSqM} sq m)`;
      return raw.slice(0, 120);
    }

    return '';
  }
}
