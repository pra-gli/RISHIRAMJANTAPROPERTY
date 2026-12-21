import { describe, expect, it } from 'vitest';
import {
  NEPAL_ADMIN_DATASET_METADATA,
  NEPAL_DISTRICTS,
  NEPAL_LOCAL_LEVELS,
  NEPAL_NSO_MAPPING_ANOMALIES,
  NEPAL_PROVINCES,
} from './nepal-admin-catalog.data.js';
import type { LocalLevelCategory } from './nepal-admin-catalog.types.js';
import {
  DEFAULT_NEPAL_ADMIN_CATALOG,
  validateCatalogIntegrity,
} from '../services/nepal-admin-catalog.service.js';

describe('NepalAdminCatalog static dataset integrity', () => {
  it('records authoritative provenance, fallback disclosure, and MoFAGA 2081 unavailability', () => {
    expect(NEPAL_ADMIN_DATASET_METADATA.datasetId).toBe(
      'nepal-admin-catalog-nso2021-fallback',
    );
    expect(NEPAL_ADMIN_DATASET_METADATA.publicationStatus).toBe(
      'PROVISIONAL_FALLBACK_VERIFIED',
    );
    expect(NEPAL_ADMIN_DATASET_METADATA.hierarchySource.sourceUrl).toBe(
      'https://fhir.digitalhealth.gov.np/core/en/CodeSystem-nepal-administrative-location.json',
    );
    expect(NEPAL_ADMIN_DATASET_METADATA.wardCountFallbackSource.sourceUrl).toBe(
      'https://censusresults.nsonepal.gov.np/downloads/ward',
    );
    expect(
      NEPAL_ADMIN_DATASET_METADATA.aggregateCrossCheckSource.sourceUrl,
    ).toBe(
      'https://giwmscdnone.gov.np/media/pdf_upload/Statistical%20Pocket%20book%20-%20Nepal%202024-compressed_cdxhdwp.pdf',
    );
    expect(
      NEPAL_ADMIN_DATASET_METADATA.unavailablePrimarySource.intendedUrl,
    ).toBe('https://mofaga.gov.np/index.php/detail/3249');
    expect(NEPAL_ADMIN_DATASET_METADATA.unavailablePrimarySource.status).toBe(
      'UNREACHABLE_DURING_IMPLEMENTATION',
    );
    expect(
      NEPAL_ADMIN_DATASET_METADATA.limitations.some((line) =>
        line.includes('does NOT represent a verified MoFAGA 2081 dataset'),
      ),
    ).toBe(true);
  });

  it('contains exact counts of 7 provinces, 77 districts, 753 local levels, and 6,743 wards', () => {
    expect(NEPAL_PROVINCES).toHaveLength(7);
    expect(NEPAL_DISTRICTS).toHaveLength(77);
    expect(NEPAL_LOCAL_LEVELS).toHaveLength(753);

    const totalWards = NEPAL_LOCAL_LEVELS.reduce(
      (sum, item) => sum + item.wardCount,
      0,
    );
    expect(totalWards).toBe(6743);

    const byCategory = NEPAL_LOCAL_LEVELS.reduce<
      Record<LocalLevelCategory, number>
    >(
      (acc, item) => {
        acc[item.category] += 1;
        return acc;
      },
      {
        METROPOLITAN_CITY: 0,
        SUB_METROPOLITAN_CITY: 0,
        MUNICIPALITY: 0,
        RURAL_MUNICIPALITY: 0,
      },
    );

    expect(byCategory).toEqual({
      METROPOLITAN_CITY: 6,
      SUB_METROPOLITAN_CITY: 11,
      MUNICIPALITY: 276,
      RURAL_MUNICIPALITY: 460,
    });
  });

  it('passes all referential, ward-sequence, and anti-fabrication integrity checks', () => {
    expect(() =>
      validateCatalogIntegrity(DEFAULT_NEPAL_ADMIN_CATALOG, {
        enforceNationalTotals: true,
      }),
    ).not.toThrow();

    for (const localLevel of NEPAL_LOCAL_LEVELS) {
      expect(Number.isSafeInteger(localLevel.wardCount)).toBe(true);
      expect(localLevel.wardCount).toBeGreaterThan(0);
      expect(localLevel.nsoCensus2021.wardRowsVerified).toBe(
        localLevel.wardCount,
      );
      expect(localLevel.nsoCensus2021.wardRange).toBe(
        `1..${localLevel.wardCount}`,
      );
      expect(localLevel.nsoCensus2021.rawLocalCodes.length).toBeGreaterThan(0);
      expect(localLevel.nsoCensus2021.nsoRawNames.length).toBeGreaterThan(0);
      expect(localLevel.nameNe).toBeNull();
    }

    for (const province of NEPAL_PROVINCES) {
      expect(province.nameNe).toBeNull();
    }
    for (const district of NEPAL_DISTRICTS) {
      expect(district.nameNe).toBeNull();
    }
  });

  it('documents every non-exact NSO-to-MoHFS mapping and the 9 NSO code/case anomalies', () => {
    expect(NEPAL_NSO_MAPPING_ANOMALIES).toHaveLength(49);

    const anomalyCodes = new Set(
      NEPAL_NSO_MAPPING_ANOMALIES.map((a) => a.mohfsLocalCode),
    );
    expect(anomalyCodes.size).toBe(49);

    // 8 split gapa-code anomalies + 1 inconsistent capitalization anomaly
    const expectedSplitAndCaseCodes = [
      '10307', // Solu Dudhakunda Municipality (C=0, C=7)
      '11201', // Miklajung Rural Municipality (C=1, C=8)
      '20314', // Aurahi Rural Municipality, Dhanusa (C=14, C=16)
      '30404', // Tripurasundari Rural Municipality, Dhading (C=4, C=10)
      '31210', // Bagmati Rural Municipality, Makwanpur (C=6, C=10)
      '40503', // Annapurna Rural Municipality, Kaski (C=1, C=3)
      '41106', // Nisikhola Rural Municipality (C=0, C=6)
      '70905', // Dodharachadani Municipality (C=3, C=5)
    ];
    for (const code of expectedSplitAndCaseCodes) {
      const record = NEPAL_LOCAL_LEVELS.find((l) => l.code === code);
      expect(record).toBeDefined();
      expect(record!.nsoCensus2021.rawLocalCodes.length).toBe(2);
      expect(anomalyCodes.has(code)).toBe(true);
    }

    const lekabeshi = NEPAL_LOCAL_LEVELS.find((l) => l.code === '61003');
    expect(lekabeshi).toBeDefined();
    expect(lekabeshi!.nameEn).toBe('Lekabeshi Municipality');
    expect(lekabeshi!.nsoCensus2021.nsoRawNames).toEqual([
      'LekabeshiMunicipality',
      'lekabeshiMunicipality',
    ]);
    expect(lekabeshi!.wardCount).toBe(10);
    expect(anomalyCodes.has('61003')).toBe(true);
  });

  it('deep-freezes all exported catalog structures to prevent mutation', () => {
    expect(Object.isFrozen(NEPAL_ADMIN_DATASET_METADATA)).toBe(true);
    expect(Object.isFrozen(NEPAL_PROVINCES)).toBe(true);
    expect(Object.isFrozen(NEPAL_DISTRICTS)).toBe(true);
    expect(Object.isFrozen(NEPAL_LOCAL_LEVELS)).toBe(true);
    expect(Object.isFrozen(NEPAL_LOCAL_LEVELS[0])).toBe(true);
    expect(() => {
      (NEPAL_LOCAL_LEVELS[0] as { wardCount: number }).wardCount = 999;
    }).toThrow(TypeError);
  });
});
