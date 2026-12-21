import fs from 'node:fs';
import path from 'node:path';
import { BadRequestException } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import {
  MeasurementSystem,
  PriceUnit,
} from '../../../generated/prisma/enums.js';
import {
  LandMeasurementService,
  MEASUREMENT_DECIMAL_PRECISION,
  PropertyDecimal,
} from './land-measurement.service.js';

describe('LandMeasurementService (unit)', () => {
  const service = new LandMeasurementService();

  it('configures isolated Decimal precision = 28 and rounding = ROUND_HALF_UP', () => {
    expect(MEASUREMENT_DECIMAL_PRECISION).toBe(28);
    expect(PropertyDecimal.precision).toBe(28);
    expect(PropertyDecimal.rounding).toBe(Decimal.ROUND_HALF_UP);
  });

  it('does not use Number() or parseFloat() on measurement decimal values in implementation', () => {
    const srcPath = path.resolve(
      process.cwd(),
      'src/modules/properties/services/land-measurement.service.ts',
    );
    const source = fs.readFileSync(srcPath, 'utf8');
    expect(source).not.toContain('parseFloat');
    expect(source).not.toContain('Number.parseFloat');
    // Only BigInt -> Number conversion for bounded integer PostgreSQL fields is permitted
    const numberCalls = source.match(/\bNumber\(/g) ?? [];
    expect(numberCalls).toHaveLength(1);
    expect(source).toContain('Number(asBigInt)');
  });

  it('converts every approved Ropani-system and Bigha-system unit factor exactly', () => {
    const oneRopani = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
      ropani: 1,
      aana: '0',
      paisa: '0',
      daam: '0',
    });
    expect(oneRopani.aana).toBe('0.00');
    expect(oneRopani.paisa).toBe('0.00');
    expect(oneRopani.daam).toBe('0.00');
    expect(oneRopani.derivedAreaSqFeet).toBe('5476.0000');
    expect(oneRopani.canonicalAreaSqMeters).toBe('508.737047');

    const oneAana = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
      ropani: 0,
      aana: '1',
      paisa: '0',
      daam: '0',
    });
    expect(oneAana.aana).toBe('1.00');
    expect(oneAana.derivedAreaSqFeet).toBe('342.2500');
    expect(oneAana.canonicalAreaSqMeters).toBe('31.796065');

    const onePaisa = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
      ropani: 0,
      aana: '0',
      paisa: '1',
      daam: '0',
    });
    expect(onePaisa.paisa).toBe('1.00');
    expect(onePaisa.derivedAreaSqFeet).toBe('85.5625');
    expect(onePaisa.canonicalAreaSqMeters).toBe('7.949016');

    const oneDaam = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
      ropani: 0,
      aana: '0',
      paisa: '0',
      daam: '1',
    });
    expect(oneDaam.daam).toBe('1.00');
    expect(oneDaam.derivedAreaSqFeet).toBe('21.3906');
    expect(oneDaam.canonicalAreaSqMeters).toBe('1.987254');

    const oneBigha = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
      bigha: 1,
      kattha: '0',
      dhur: '0',
    });
    expect(oneBigha.kattha).toBe('0.00');
    expect(oneBigha.dhur).toBe('0.00');
    expect(oneBigha.derivedAreaSqFeet).toBe('72900.0000');
    expect(oneBigha.canonicalAreaSqMeters).toBe('6772.631616');

    const oneKattha = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
      bigha: 0,
      kattha: '1',
      dhur: '0',
    });
    expect(oneKattha.kattha).toBe('1.00');
    expect(oneKattha.derivedAreaSqFeet).toBe('3645.0000');
    expect(oneKattha.canonicalAreaSqMeters).toBe('338.631581');

    const oneDhur = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
      bigha: 0,
      kattha: '0',
      dhur: '1',
    });
    expect(oneDhur.dhur).toBe('1.00');
    expect(oneDhur.derivedAreaSqFeet).toBe('182.2500');
    expect(oneDhur.canonicalAreaSqMeters).toBe('16.931579');

    const oneSqFt = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.SQ_FT,
      enteredAreaValue: '1',
    });
    expect(oneSqFt.derivedAreaSqFeet).toBe('1.0000');
    expect(oneSqFt.canonicalAreaSqMeters).toBe('0.092903');
  });

  it('supports fractional Aana, Paisa, Daam, Kattha, and Dhur in LandParcel persistence calculations and preserves inputs', () => {
    const hillWholeParcel = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
      ropani: 0,
      aana: '4',
      paisa: '2',
      daam: '1.75',
    });
    expect(hillWholeParcel.ropani).toBe(0);
    expect(hillWholeParcel.aana).toBe('4.00');
    expect(hillWholeParcel.paisa).toBe('2.00');
    expect(hillWholeParcel.daam).toBe('1.75');
    expect(hillWholeParcel.derivedAreaSqFeet).toBe('1577.5586');
    expect(hillWholeParcel.canonicalAreaSqMeters).toBe('146.559989');

    const hillFractionalParcel = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
      ropani: 0,
      aana: '2.5',
      paisa: '1.25',
      daam: '1.75',
    });
    expect(hillFractionalParcel.ropani).toBe(0);
    expect(hillFractionalParcel.aana).toBe('2.50');
    expect(hillFractionalParcel.paisa).toBe('1.25');
    expect(hillFractionalParcel.daam).toBe('1.75');
    expect(hillFractionalParcel.derivedAreaSqFeet).toBe('1000.0117');
    expect(hillFractionalParcel.canonicalAreaSqMeters).toBe('92.904129');

    const teraiFractionalParcel = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
      bigha: 1,
      kattha: '3.5',
      dhur: '12.50',
    });
    expect(teraiFractionalParcel.bigha).toBe(1);
    expect(teraiFractionalParcel.kattha).toBe('3.50');
    expect(teraiFractionalParcel.dhur).toBe('12.50');
    expect(teraiFractionalParcel.derivedAreaSqFeet).toBe('87935.6250');
    expect(teraiFractionalParcel.canonicalAreaSqMeters).toBe('8169.486887');
  });

  it('supports fractional Aana, Paisa, Daam, Kattha, and Dhur in convertFractionalTraditionalUnits', () => {
    const hillFractional = service.convertFractionalTraditionalUnits({
      measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
      aana: '2.5',
      paisa: '1.25',
      daam: '0.75',
    });
    // 2.5*342.25 + 1.25*85.5625 + 0.75*21.390625 = 855.625 + 106.953125 + 16.04296875 = 978.62109375
    expect(hillFractional.exactAreaSqFeet).toBe('978.62109375');
    expect(hillFractional.derivedAreaSqFeet).toBe('978.6211');
    expect(hillFractional.canonicalAreaSqMeters).toBe('90.916875');

    const teraiFractional = service.convertFractionalTraditionalUnits({
      measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
      kattha: '3.5',
      dhur: '10.25',
    });
    // 3.5*3645 + 10.25*182.25 = 12757.5 + 1868.0625 = 14625.5625
    expect(teraiFractional.exactAreaSqFeet).toBe('14625.5625');
    expect(teraiFractional.derivedAreaSqFeet).toBe('14625.5625');
    expect(teraiFractional.canonicalAreaSqMeters).toBe('1358.759218');
  });

  it('handles repeating decimals and ROUND_HALF_UP accurately on SQ_METER conversion', () => {
    // 1 / 0.09290304 = 10.763910416709722308333505555...
    const oneSqM = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.SQ_METER,
      enteredAreaValue: '1',
    });
    expect(oneSqM.enteredAreaValue).toBe('1.0000');
    expect(oneSqM.canonicalAreaSqMeters).toBe('1.000000');
    expect(oneSqM.derivedAreaSqFeet).toBe('10.7639');

    // Halfway rounding test: 1.5 Daam = 32.0859375 sq ft -> 32.0859, 0.5 Daam = 10.6953125 -> 10.6953
    // Direct ROUND_HALF_UP on 1000000 sq m: 10763910.4167
    const largeSqM = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.SQ_METER,
      enteredAreaValue: '1000000.0000',
    });
    expect(largeSqM.derivedAreaSqFeet).toBe('10763910.4167');
  });

  it('rejects non-integer ropani/bigha, >2 decimal place sub-units, upper bounds, and precision overflow', () => {
    // Integer-only persistence columns: ropani and bigha reject fractional inputs without silent truncation
    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 1.5,
        aana: '0',
        paisa: '0',
        daam: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
        bigha: '1.5',
        kattha: '0',
        dhur: '0',
      }),
    ).toThrow(BadRequestException);

    // Upper-bound enforcement: aana < 16, paisa < 4, daam < 4, kattha < 20, dhur < 20
    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 0,
        aana: '16',
        paisa: '0',
        daam: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 0,
        aana: '0',
        paisa: '4',
        daam: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
        bigha: 0,
        kattha: '20',
        dhur: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
        bigha: 0,
        kattha: '0',
        dhur: '20',
      }),
    ).toThrow(BadRequestException);

    // Scale overflow (> 2 dp) on aana, paisa, daam, kattha, dhur, and > 4 dp on enteredAreaValue
    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 0,
        aana: '1.234',
        paisa: '0',
        daam: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 0,
        aana: '1',
        paisa: '0.123',
        daam: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 0,
        aana: '1',
        paisa: '0',
        daam: '1.234',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.BIGHA_SYSTEM,
        bigha: 0,
        kattha: '2.345',
        dhur: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.SQ_FT,
        enteredAreaValue: '100.12345',
      }),
    ).toThrow(BadRequestException);

    // Precision overflow on DECIMAL(18, 6) canonicalAreaSqMeters (max 12 integer digits)
    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.SQ_METER,
        enteredAreaValue: '9999999999999.0000',
      }),
    ).toThrow(BadRequestException);

    // Monetary DECIMAL(16, 2) overflow (> 14 integer digits or > 2 dp)
    expect(() =>
      service.validateMonetaryDecimal('123456789012345.00', 'askingPriceNpr'),
    ).toThrow(BadRequestException);
    expect(() =>
      service.validateMonetaryDecimal('1000.123', 'askingPriceNpr'),
    ).toThrow(BadRequestException);
  });

  it('rejects negative zero, negative, malformed, non-string decimal inputs, and mixed-system fields', () => {
    // Negative-zero rejection across decimal boundaries
    expect(() =>
      service.parseDecimalString('-0', 'aana', {
        maxPrecision: 6,
        maxScale: 2,
        min: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.parseDecimalString('-0.00', 'daam', {
        maxPrecision: 6,
        maxScale: 2,
        min: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 1,
        aana: '-0.00',
        paisa: '0',
        daam: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 0,
        aana: 1 as unknown as string,
        paisa: '0',
        daam: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 0,
        aana: '1',
        paisa: '0',
        daam: 1 as unknown as string,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 0,
        aana: '1',
        paisa: '0',
        daam: '-0.5',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 0,
        aana: '1',
        paisa: '0',
        daam: '4.00',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.SQ_FT,
        enteredAreaValue: '1e5',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.SQ_FT,
        enteredAreaValue: 'NaN',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 0,
        aana: '0',
        paisa: '0',
        daam: '0',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateParcelMeasurement({
        measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
        ropani: 1,
        aana: '0',
        paisa: '0',
        daam: '0',
        bigha: 1,
      }),
    ).toThrow(BadRequestException);
  });

  it('aggregates Property areas without double-counting parcel land and built-up area', () => {
    const parcel = service.calculateParcelMeasurement({
      measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
      ropani: 0,
      aana: '4',
      paisa: '0',
      daam: '0',
    });

    // (true, true): land + structure MUST NOT sum land area and built-up area
    const houseSummary = service.computePropertyAreaSummary({
      requiresLandMeasurement: true,
      requiresBuiltUpMeasurement: true,
      parcels: [parcel],
      builtUpAreaSqFeet: '2400',
    });
    expect(houseSummary.canonicalAreaSqMeters).toBe(
      parcel.canonicalAreaSqMeters,
    );
    expect(houseSummary.derivedAreaSqFeet).toBe(parcel.derivedAreaSqFeet);
    expect(houseSummary.builtUpAreaSqFeet).toBe('2400.0000');
    expect(houseSummary.builtUpAreaSqMeters).toBe('222.967296');

    // (false, true): unit-only rejects land parcels
    expect(() =>
      service.computePropertyAreaSummary({
        requiresLandMeasurement: false,
        requiresBuiltUpMeasurement: true,
        parcels: [parcel],
        builtUpAreaSqFeet: '1200',
      }),
    ).toThrow(BadRequestException);

    const flatSummary = service.computePropertyAreaSummary({
      requiresLandMeasurement: false,
      requiresBuiltUpMeasurement: true,
      parcels: [],
      builtUpAreaSqFeet: '1200',
    });
    expect(flatSummary.canonicalAreaSqMeters).toBe('111.483648');
    expect(flatSummary.derivedAreaSqFeet).toBe('1200.0000');

    // Price unit checks
    expect(() =>
      service.validatePriceUnitCompatibility({
        requiresLandMeasurement: false,
        requiresBuiltUpMeasurement: true,
        canonicalAreaSqMeters: '111.483648',
        priceUnit: PriceUnit.PER_AANA,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.validatePriceUnitCompatibility({
        requiresLandMeasurement: false,
        requiresBuiltUpMeasurement: false,
        canonicalAreaSqMeters: '0.000000',
        priceUnit: PriceUnit.PER_SQ_FT,
      }),
    ).toThrow(BadRequestException);
  });
});
