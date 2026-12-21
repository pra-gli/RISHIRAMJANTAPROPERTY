import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { NepalAdminCatalogDataset } from '../data/nepal-admin-catalog.types.js';
import {
  DEFAULT_NEPAL_ADMIN_CATALOG,
  NepalAdminCatalogService,
  validateCatalogIntegrity,
} from './nepal-admin-catalog.service.js';

function cloneDataset(): NepalAdminCatalogDataset {
  return structuredClone<NepalAdminCatalogDataset>(DEFAULT_NEPAL_ADMIN_CATALOG);
}

describe('NepalAdminCatalogService (unit)', () => {
  const service = new NepalAdminCatalogService();

  it('returns dataset metadata and provenance without coordinates or external network calls', () => {
    const metadata = service.getDatasetMetadata();
    expect(metadata.expectedTotals).toEqual({
      provinces: 7,
      districts: 77,
      localLevels: 753,
      totalWards: 6743,
    });
    expect(metadata.unavailablePrimarySource.intendedUrl).toBe(
      'https://mofaga.gov.np/index.php/detail/3249',
    );
    expect(service.getMappingAnomalies()).toHaveLength(49);
  });

  it('looks up provinces and districts by exact string code', () => {
    const provinces = service.getProvinces();
    expect(provinces).toHaveLength(7);

    const sudurpashchim = service.getProvinceByCode('7');
    expect(sudurpashchim?.nameEn).toBe('Sudurpashchim Province');
    expect(service.getProvinceByCode('07')).toBeNull();
    expect(service.getProvinceByCode(' 7 ')).toBeNull();
    expect(service.getProvinceByCode('')).toBeNull();

    const p7Districts = service.getDistrictsByProvince('7');
    expect(p7Districts).toHaveLength(9);

    const kanchanpur = service.getDistrictByCode('709');
    expect(kanchanpur?.nameEn).toBe('Kanchanpur');
    expect(kanchanpur?.provinceCode).toBe('7');
    expect(kanchanpur?.nsoDistrictCode2021).toBe('72');
  });

  it('resolves Punarbas Municipality, Kanchanpur (70907) with 11 verified wards', () => {
    const local = service.getLocalLevelByCode('70907');
    expect(local?.nameEn).toBe('Punarbas Municipality');
    expect(local?.category).toBe('MUNICIPALITY');
    expect(local?.wardCount).toBe(11);

    const hierarchy = service.resolveAdministrativeHierarchy('70907');
    expect(hierarchy.province.code).toBe('7');
    expect(hierarchy.province.nameEn).toBe('Sudurpashchim Province');
    expect(hierarchy.district.code).toBe('709');
    expect(hierarchy.district.nameEn).toBe('Kanchanpur');
    expect(hierarchy.localLevel.code).toBe('70907');
    expect(hierarchy.validWardRange).toEqual({ min: 1, max: 11 });

    expect(service.getWardCount('70907')).toBe(11);
    expect(service.isValidWardNumber('70907', 1)).toBe(true);
    expect(service.isValidWardNumber('70907', 6)).toBe(true);
    expect(service.isValidWardNumber('70907', 11)).toBe(true);
    expect(service.isValidWardNumber('70907', 0)).toBe(false);
    expect(service.isValidWardNumber('70907', -1)).toBe(false);
    expect(service.isValidWardNumber('70907', 12)).toBe(false);
    expect(service.isValidWardNumber('70907', 1.5)).toBe(false);
    expect(service.getValidWardNumbers('70907')).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ]);
  });

  it('resolves Dhangadhi Sub-Metropolitan City, Kailali (70813) with 19 verified wards', () => {
    const kailaliLocals = service.getLocalLevelsByDistrict('708');
    expect(kailaliLocals.length).toBeGreaterThan(0);

    const hierarchy = service.resolveAdministrativeHierarchy('70813');
    expect(hierarchy.province.nameEn).toBe('Sudurpashchim Province');
    expect(hierarchy.district.nameEn).toBe('Kailali');
    expect(hierarchy.localLevel.nameEn).toBe('Dhangadhi Sub-Metropolitan City');
    expect(hierarchy.localLevel.category).toBe('SUB_METROPOLITAN_CITY');
    expect(hierarchy.validWardRange).toEqual({ min: 1, max: 19 });

    expect(service.getWardCount('70813')).toBe(19);
    expect(service.isValidWardNumber('70813', 1)).toBe(true);
    expect(service.isValidWardNumber('70813', 19)).toBe(true);
    expect(service.isValidWardNumber('70813', 0)).toBe(false);
    expect(service.isValidWardNumber('70813', 20)).toBe(false);
    expect(() => service.assertValidWardNumber('70813', 20)).toThrow(
      BadRequestException,
    );
    expect(() => service.assertValidWardNumber('70813', 0)).toThrow(
      BadRequestException,
    );
    expect(() => service.assertValidWardNumber('70813', 19)).not.toThrow();
  });

  it('supports deterministic alias, transliteration, rename, and scoped homonym lookup without fuzzy guessing', () => {
    // Case-insensitive + whitespace-normalized + alias match
    expect(
      service
        .findLocalLevelByName('  punarbas   nagarpalika ')
        .map((l) => l.code),
    ).toEqual(['70907']);
    expect(
      service
        .findLocalLevelByName('Dhangadhi Upamahanagarpalika')
        .map((l) => l.code),
    ).toEqual(['70813']);
    expect(
      service
        .findLocalLevelByName('Janakpurdham Sub-Metropolitan City')
        .map((l) => l.code),
    ).toEqual(['20315']);
    expect(
      service
        .findLocalLevelByName('Likhu Tamakoshi Rural Municipality')
        .map((l) => l.code),
    ).toEqual(['31003']);
    expect(
      service
        .findLocalLevelByName('Solu Dhudhakunda Municipality')
        .map((l) => l.code),
    ).toEqual(['10307']);
    expect(
      service
        .findLocalLevelByName('Dodhara Chandani Municipality')
        .map((l) => l.code),
    ).toEqual(['70905']);

    // District & province aliases
    expect(service.findProvinceByName('Sudurpashchim')[0]?.code).toBe('7');
    expect(service.findDistrictByName('Chitawan')[0]?.code).toBe('313');

    // Legitimate homonyms across districts return ALL matches explicitly unless scoped
    const aurahiMatches = service.findLocalLevelByName(
      'Aurahi Rural Municipality',
    );
    expect(aurahiMatches.map((m) => m.code)).toEqual(['20216', '20314']);
    expect(
      service
        .findLocalLevelByName('Aurahi Rural Municipality', {
          districtCode: '203',
        })
        .map((m) => m.code),
    ).toEqual(['20314']);

    // Strictly no fuzzy or prefix guessing
    expect(service.findLocalLevelByName('Punar')).toEqual([]);
    expect(service.findLocalLevelByName('Likhu')).toEqual([]);
    expect(service.findLocalLevelByName('Dhangadhi City')).toEqual([]);
  });

  it('throws NotFoundException on unknown administrative codes', () => {
    expect(() => service.getDistrictsByProvince('99')).toThrow(
      NotFoundException,
    );
    expect(() => service.getLocalLevelsByDistrict('999')).toThrow(
      NotFoundException,
    );
    expect(() => service.resolveAdministrativeHierarchy('99999')).toThrow(
      NotFoundException,
    );
    expect(() => service.getWardCount('99999')).toThrow(NotFoundException);
    expect(() => service.assertValidWardNumber('99999', 1)).toThrow(
      NotFoundException,
    );
    expect(service.isValidWardNumber('99999', 1)).toBe(false);
    expect(() =>
      service.findLocalLevelByName('Punarbas Municipality', {
        provinceCode: '99',
      }),
    ).toThrow(NotFoundException);
  });

  it('rejects duplicate codes, missing parents, invalid categories, invalid ward counts, aggregate mismatches, and fabricated coordinates', () => {
    // Duplicate local-level code
    const dupDataset = cloneDataset();
    (dupDataset.localLevels[1] as { code: string }).code =
      dupDataset.localLevels[0].code;
    expect(() => validateCatalogIntegrity(dupDataset)).toThrow(
      /Duplicate registry code/,
    );

    // Missing parent province on district
    const missingProvinceDataset = cloneDataset();
    (
      missingProvinceDataset.districts[0] as { provinceCode: string }
    ).provinceCode = '99';
    expect(() => validateCatalogIntegrity(missingProvinceDataset)).toThrow(
      /references missing province/,
    );

    // Missing parent district on local level
    const missingDistrictDataset = cloneDataset();
    (
      missingDistrictDataset.localLevels[0] as { districtCode: string }
    ).districtCode = '999';
    expect(() => validateCatalogIntegrity(missingDistrictDataset)).toThrow(
      /references missing district/,
    );

    // Zero ward count rejected
    const zeroWardDataset = cloneDataset();
    (zeroWardDataset.localLevels[0] as { wardCount: number }).wardCount = 0;
    expect(() => validateCatalogIntegrity(zeroWardDataset)).toThrow(
      /invalid wardCount/,
    );

    // Aggregate ward total mismatch rejected (when individual ward counts stay positive)
    const badAggregateDataset = cloneDataset();
    (badAggregateDataset.localLevels[0] as { wardCount: number }).wardCount +=
      1;
    expect(() => validateCatalogIntegrity(badAggregateDataset)).toThrow(
      /Expected 6743 total wards/,
    );

    // Invalid category rejected
    const badCategoryDataset = cloneDataset();
    (badCategoryDataset.localLevels[0] as { category: string }).category =
      'TOWN_COUNCIL';
    expect(() => validateCatalogIntegrity(badCategoryDataset)).toThrow(
      /invalid category/,
    );

    // Fabricated coordinates rejected
    const withCoordsDataset = cloneDataset();
    (
      withCoordsDataset.localLevels[0] as unknown as Record<string, unknown>
    ).latitude = 27.7172;
    expect(() => validateCatalogIntegrity(withCoordsDataset)).toThrow(
      /forbidden field "latitude"/,
    );

    // Ambiguous same-district alias collision rejected
    const ambiguousAliasDataset = cloneDataset();
    const first = ambiguousAliasDataset.localLevels[0];
    const sameDistrictSibling = ambiguousAliasDataset.localLevels.find(
      (l) => l.districtCode === first.districtCode && l.code !== first.code,
    );
    expect(sameDistrictSibling).toBeDefined();
    (
      sameDistrictSibling!.aliases as Array<{
        alias: string;
        kind: string;
        language: 'en';
        sourceRef: string;
        isSearchable: boolean;
        effectiveDate: null;
      }>
    ).push({
      alias: first.nameEn,
      kind: 'OFFICIAL_VARIANT',
      language: 'en',
      sourceRef: 'test',
      isSearchable: true,
      effectiveDate: null,
    });
    expect(() => validateCatalogIntegrity(ambiguousAliasDataset)).toThrow(
      /Ambiguous alias collision within district/,
    );
  });
});
