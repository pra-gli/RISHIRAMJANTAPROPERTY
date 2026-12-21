import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  deepFreeze,
  NEPAL_ADMIN_DATASET_METADATA,
  NEPAL_DISTRICTS,
  NEPAL_LOCAL_LEVELS,
  NEPAL_NSO_MAPPING_ANOMALIES,
  NEPAL_PROVINCES,
} from '../data/nepal-admin-catalog.data.js';
import type {
  LocalLevelCategory,
  MappingAnomalyAuditEntry,
  NepalAdminCatalogDataset,
  NepalAdminDatasetMetadata,
  NepalDistrictRecord,
  NepalLocalLevelRecord,
  NepalProvinceRecord,
  ResolvedAdministrativeHierarchy,
} from '../data/nepal-admin-catalog.types.js';

export const NEPAL_ADMIN_CATALOG_DATASET = Symbol(
  'NEPAL_ADMIN_CATALOG_DATASET',
);

const VALID_LOCAL_LEVEL_CATEGORIES = new Set<LocalLevelCategory>([
  'METROPOLITAN_CITY',
  'SUB_METROPOLITAN_CITY',
  'MUNICIPALITY',
  'RURAL_MUNICIPALITY',
]);

const FORBIDDEN_COORDINATE_OR_STATUS_KEYS = new Set([
  'lat',
  'lng',
  'lon',
  'latitude',
  'longitude',
  'coordinates',
  'centroid',
  'exactLocation',
  'publicLocation',
  'deprecated',
  'isDeprecated',
  'deprecatedAt',
]);

export interface AdminLookupScope {
  readonly provinceCode?: string;
  readonly districtCode?: string;
}

export interface CatalogIntegrityOptions {
  readonly enforceNationalTotals?: boolean;
}

export const DEFAULT_NEPAL_ADMIN_CATALOG: NepalAdminCatalogDataset =
  Object.freeze({
    metadata: NEPAL_ADMIN_DATASET_METADATA,
    provinces: NEPAL_PROVINCES,
    districts: NEPAL_DISTRICTS,
    localLevels: NEPAL_LOCAL_LEVELS,
    mappingAuditAnomalies: NEPAL_NSO_MAPPING_ANOMALIES,
  });

/**
 * Normalizes an English or Nepali administrative label for deterministic exact
 * lookup (Unicode NFC + trim + collapsed whitespace + ASCII case-folding).
 */
export function normalizeAdminLookupTerm(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function assertNoForbiddenFields(value: unknown, pathLabel: string): void {
  if (!value || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenFields(value[i], `${pathLabel}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_COORDINATE_OR_STATUS_KEYS.has(k)) {
      throw new Error(
        `Catalog integrity violation: forbidden field "${k}" present at ${pathLabel}`,
      );
    }
    assertNoForbiddenFields(v, `${pathLabel}.${k}`);
  }
}

/**
 * Validates structural, referential, category, ward-count, and aggregate
 * integrity for a Nepal administrative catalog dataset.
 */
export function validateCatalogIntegrity(
  dataset: NepalAdminCatalogDataset,
  options: CatalogIntegrityOptions = { enforceNationalTotals: true },
): void {
  const enforceNationalTotals = options.enforceNationalTotals ?? true;
  const seenRegistryCodes = new Set<string>();
  const provinceMap = new Map<string, NepalProvinceRecord>();
  const districtMap = new Map<string, NepalDistrictRecord>();
  const localLevelMap = new Map<string, NepalLocalLevelRecord>();

  for (const province of dataset.provinces) {
    if (!province.code || province.code.trim() !== province.code) {
      throw new Error(`Invalid province code: "${province.code}"`);
    }
    if (seenRegistryCodes.has(province.code)) {
      throw new Error(`Duplicate registry code on province: ${province.code}`);
    }
    seenRegistryCodes.add(province.code);
    provinceMap.set(province.code, province);
    assertNoForbiddenFields(province, `province(${province.code})`);
  }

  for (const district of dataset.districts) {
    if (!district.code || district.code.trim() !== district.code) {
      throw new Error(`Invalid district code: "${district.code}"`);
    }
    if (seenRegistryCodes.has(district.code)) {
      throw new Error(`Duplicate registry code on district: ${district.code}`);
    }
    if (!provinceMap.has(district.provinceCode)) {
      throw new Error(
        `District ${district.code} (${district.nameEn}) references missing province ${district.provinceCode}`,
      );
    }
    seenRegistryCodes.add(district.code);
    districtMap.set(district.code, district);
    assertNoForbiddenFields(district, `district(${district.code})`);
  }

  let totalWards = 0;
  for (const localLevel of dataset.localLevels) {
    if (!localLevel.code || localLevel.code.trim() !== localLevel.code) {
      throw new Error(`Invalid local level code: "${localLevel.code}"`);
    }
    if (seenRegistryCodes.has(localLevel.code)) {
      throw new Error(
        `Duplicate registry code on local level: ${localLevel.code}`,
      );
    }
    const parentDistrict = districtMap.get(localLevel.districtCode);
    if (!parentDistrict) {
      throw new Error(
        `Local level ${localLevel.code} (${localLevel.nameEn}) references missing district ${localLevel.districtCode}`,
      );
    }
    if (parentDistrict.provinceCode !== localLevel.provinceCode) {
      throw new Error(
        `Local level ${localLevel.code} provinceCode (${localLevel.provinceCode}) disagrees with district ${parentDistrict.code} provinceCode (${parentDistrict.provinceCode})`,
      );
    }
    if (!provinceMap.has(localLevel.provinceCode)) {
      throw new Error(
        `Local level ${localLevel.code} references missing province ${localLevel.provinceCode}`,
      );
    }
    if (!VALID_LOCAL_LEVEL_CATEGORIES.has(localLevel.category)) {
      throw new Error(
        `Local level ${localLevel.code} has invalid category "${String(localLevel.category)}"`,
      );
    }
    if (
      !Number.isSafeInteger(localLevel.wardCount) ||
      localLevel.wardCount <= 0
    ) {
      throw new Error(
        `Local level ${localLevel.code} (${localLevel.nameEn}) has invalid wardCount ${String(localLevel.wardCount)}`,
      );
    }
    seenRegistryCodes.add(localLevel.code);
    localLevelMap.set(localLevel.code, localLevel);
    totalWards += localLevel.wardCount;
    assertNoForbiddenFields(localLevel, `localLevel(${localLevel.code})`);
  }

  // Verify every documented alias within a local level is unique inside its district
  // unless an explicit district homonym legitimately exists in source data.
  const perDistrictAliasTargets = new Map<string, Set<string>>();
  for (const localLevel of dataset.localLevels) {
    const terms = new Set<string>([
      normalizeAdminLookupTerm(localLevel.nameEn),
    ]);
    if (localLevel.nameNe) {
      terms.add(normalizeAdminLookupTerm(localLevel.nameNe));
    }
    for (const entry of localLevel.aliases) {
      if (entry.isSearchable) {
        terms.add(normalizeAdminLookupTerm(entry.alias));
      }
    }
    for (const term of terms) {
      const scopedKey = `${localLevel.districtCode}::${term}`;
      let targets = perDistrictAliasTargets.get(scopedKey);
      if (!targets) {
        targets = new Set<string>();
        perDistrictAliasTargets.set(scopedKey, targets);
      }
      targets.add(localLevel.code);
      if (targets.size > 1) {
        throw new Error(
          `Ambiguous alias collision within district ${localLevel.districtCode} for term "${term}": ${[...targets].join(', ')}`,
        );
      }
    }
  }

  if (enforceNationalTotals) {
    const expected = dataset.metadata.expectedTotals;
    if (dataset.provinces.length !== expected.provinces) {
      throw new Error(
        `Expected ${expected.provinces} provinces, found ${dataset.provinces.length}`,
      );
    }
    if (dataset.districts.length !== expected.districts) {
      throw new Error(
        `Expected ${expected.districts} districts, found ${dataset.districts.length}`,
      );
    }
    if (dataset.localLevels.length !== expected.localLevels) {
      throw new Error(
        `Expected ${expected.localLevels} local levels, found ${dataset.localLevels.length}`,
      );
    }
    if (totalWards !== expected.totalWards) {
      throw new Error(
        `Expected ${expected.totalWards} total wards, found ${totalWards}`,
      );
    }
  }
}

@Injectable()
export class NepalAdminCatalogService {
  private readonly dataset: NepalAdminCatalogDataset;
  private readonly provinceByCode = new Map<string, NepalProvinceRecord>();
  private readonly districtByCode = new Map<string, NepalDistrictRecord>();
  private readonly districtsByProvince = new Map<
    string,
    readonly NepalDistrictRecord[]
  >();
  private readonly localLevelByCode = new Map<string, NepalLocalLevelRecord>();
  private readonly localLevelsByDistrict = new Map<
    string,
    readonly NepalLocalLevelRecord[]
  >();
  private readonly localLevelsBySearchTerm = new Map<
    string,
    readonly NepalLocalLevelRecord[]
  >();
  private readonly districtsBySearchTerm = new Map<
    string,
    readonly NepalDistrictRecord[]
  >();
  private readonly provincesBySearchTerm = new Map<
    string,
    readonly NepalProvinceRecord[]
  >();

  constructor(
    @Optional()
    @Inject(NEPAL_ADMIN_CATALOG_DATASET)
    dataset?: NepalAdminCatalogDataset,
  ) {
    this.dataset = deepFreeze(dataset ?? DEFAULT_NEPAL_ADMIN_CATALOG);
    validateCatalogIntegrity(this.dataset, { enforceNationalTotals: true });
    this.buildIndexes();
  }

  getDatasetMetadata(): NepalAdminDatasetMetadata {
    return this.dataset.metadata;
  }

  getMappingAnomalies(): readonly MappingAnomalyAuditEntry[] {
    return this.dataset.mappingAuditAnomalies;
  }

  getProvinces(): readonly NepalProvinceRecord[] {
    return this.dataset.provinces;
  }

  getProvinceByCode(code: string): NepalProvinceRecord | null {
    if (!code || code.trim() !== code) {
      return null;
    }
    return this.provinceByCode.get(code) ?? null;
  }

  getDistricts(): readonly NepalDistrictRecord[] {
    return this.dataset.districts;
  }

  getDistrictsByProvince(provinceCode: string): readonly NepalDistrictRecord[] {
    const province = this.getProvinceByCode(provinceCode);
    if (!province) {
      throw new NotFoundException(
        `Unknown Nepal province code "${provinceCode}"`,
      );
    }
    return this.districtsByProvince.get(province.code) ?? [];
  }

  getDistrictByCode(code: string): NepalDistrictRecord | null {
    if (!code || code.trim() !== code) {
      return null;
    }
    return this.districtByCode.get(code) ?? null;
  }

  getLocalLevelsByDistrict(
    districtCode: string,
  ): readonly NepalLocalLevelRecord[] {
    const district = this.getDistrictByCode(districtCode);
    if (!district) {
      throw new NotFoundException(
        `Unknown Nepal district code "${districtCode}"`,
      );
    }
    return this.localLevelsByDistrict.get(district.code) ?? [];
  }

  getLocalLevelByCode(code: string): NepalLocalLevelRecord | null {
    if (!code || code.trim() !== code) {
      return null;
    }
    return this.localLevelByCode.get(code) ?? null;
  }

  findProvinceByName(name: string): readonly NepalProvinceRecord[] {
    const normalized = normalizeAdminLookupTerm(name);
    if (!normalized) {
      return [];
    }
    return this.provincesBySearchTerm.get(normalized) ?? [];
  }

  findDistrictByName(
    name: string,
    scope?: { readonly provinceCode?: string },
  ): readonly NepalDistrictRecord[] {
    if (scope?.provinceCode !== undefined) {
      if (!this.getProvinceByCode(scope.provinceCode)) {
        throw new NotFoundException(
          `Unknown Nepal province code "${scope.provinceCode}"`,
        );
      }
    }
    const normalized = normalizeAdminLookupTerm(name);
    if (!normalized) {
      return [];
    }
    const matches = this.districtsBySearchTerm.get(normalized) ?? [];
    if (!scope?.provinceCode) {
      return matches;
    }
    return matches.filter((d) => d.provinceCode === scope.provinceCode);
  }

  findLocalLevelByName(
    name: string,
    scope?: AdminLookupScope,
  ): readonly NepalLocalLevelRecord[] {
    if (scope?.provinceCode !== undefined) {
      if (!this.getProvinceByCode(scope.provinceCode)) {
        throw new NotFoundException(
          `Unknown Nepal province code "${scope.provinceCode}"`,
        );
      }
    }
    if (scope?.districtCode !== undefined) {
      const district = this.getDistrictByCode(scope.districtCode);
      if (!district) {
        throw new NotFoundException(
          `Unknown Nepal district code "${scope.districtCode}"`,
        );
      }
      if (
        scope.provinceCode !== undefined &&
        district.provinceCode !== scope.provinceCode
      ) {
        return [];
      }
    }

    const normalized = normalizeAdminLookupTerm(name);
    if (!normalized) {
      return [];
    }
    const matches = this.localLevelsBySearchTerm.get(normalized) ?? [];
    if (!scope?.provinceCode && !scope?.districtCode) {
      return matches;
    }
    return matches.filter((item) => {
      if (scope.provinceCode && item.provinceCode !== scope.provinceCode) {
        return false;
      }
      if (scope.districtCode && item.districtCode !== scope.districtCode) {
        return false;
      }
      return true;
    });
  }

  resolveAdministrativeHierarchy(
    localLevelCode: string,
  ): ResolvedAdministrativeHierarchy {
    const localLevel = this.getLocalLevelByCode(localLevelCode);
    if (!localLevel) {
      throw new NotFoundException(
        `Unknown Nepal local level code "${localLevelCode}"`,
      );
    }
    const district = this.districtByCode.get(localLevel.districtCode);
    const province = this.provinceByCode.get(localLevel.provinceCode);
    if (!district || !province) {
      throw new Error(`Corrupted hierarchy for local level ${localLevel.code}`);
    }
    return {
      province,
      district,
      localLevel,
      validWardRange: {
        min: 1,
        max: localLevel.wardCount,
      },
    };
  }

  getWardCount(localLevelCode: string): number {
    const localLevel = this.getLocalLevelByCode(localLevelCode);
    if (!localLevel) {
      throw new NotFoundException(
        `Unknown Nepal local level code "${localLevelCode}"`,
      );
    }
    return localLevel.wardCount;
  }

  isValidWardNumber(localLevelCode: string, wardNumber: number): boolean {
    const localLevel = this.getLocalLevelByCode(localLevelCode);
    if (!localLevel) {
      return false;
    }
    if (!Number.isSafeInteger(wardNumber)) {
      return false;
    }
    return wardNumber >= 1 && wardNumber <= localLevel.wardCount;
  }

  assertValidWardNumber(localLevelCode: string, wardNumber: number): void {
    const localLevel = this.getLocalLevelByCode(localLevelCode);
    if (!localLevel) {
      throw new NotFoundException(
        `Unknown Nepal local level code "${localLevelCode}"`,
      );
    }
    if (
      !Number.isSafeInteger(wardNumber) ||
      wardNumber < 1 ||
      wardNumber > localLevel.wardCount
    ) {
      throw new BadRequestException(
        `Ward number ${String(wardNumber)} is out of bounds for ${localLevel.nameEn} (${localLevel.code}); expected integer between 1 and ${localLevel.wardCount}.`,
      );
    }
  }

  getValidWardNumbers(localLevelCode: string): readonly number[] {
    const wardCount = this.getWardCount(localLevelCode);
    return Object.freeze(Array.from({ length: wardCount }, (_, i) => i + 1));
  }

  private buildIndexes(): void {
    const pSearch = new Map<string, Map<string, NepalProvinceRecord>>();
    for (const province of this.dataset.provinces) {
      this.provinceByCode.set(province.code, province);
      this.indexSearchTerm(pSearch, province.nameEn, province.code, province);
      if (province.nameNe) {
        this.indexSearchTerm(pSearch, province.nameNe, province.code, province);
      }
      for (const alias of province.aliases) {
        if (alias.isSearchable) {
          this.indexSearchTerm(pSearch, alias.alias, province.code, province);
        }
      }
    }
    for (const [term, map] of pSearch) {
      this.provincesBySearchTerm.set(
        term,
        Object.freeze(
          [...map.values()].sort((a, b) => a.code.localeCompare(b.code)),
        ),
      );
    }

    const dByProv = new Map<string, NepalDistrictRecord[]>();
    const dSearch = new Map<string, Map<string, NepalDistrictRecord>>();
    for (const district of this.dataset.districts) {
      this.districtByCode.set(district.code, district);
      const list = dByProv.get(district.provinceCode) ?? [];
      list.push(district);
      dByProv.set(district.provinceCode, list);

      this.indexSearchTerm(dSearch, district.nameEn, district.code, district);
      if (district.nameNe) {
        this.indexSearchTerm(dSearch, district.nameNe, district.code, district);
      }
      for (const alias of district.aliases) {
        if (alias.isSearchable) {
          this.indexSearchTerm(dSearch, alias.alias, district.code, district);
        }
      }
    }
    for (const [provCode, list] of dByProv) {
      this.districtsByProvince.set(provCode, Object.freeze([...list]));
    }
    for (const [term, map] of dSearch) {
      this.districtsBySearchTerm.set(
        term,
        Object.freeze(
          [...map.values()].sort((a, b) => a.code.localeCompare(b.code)),
        ),
      );
    }

    const lByDist = new Map<string, NepalLocalLevelRecord[]>();
    const lSearch = new Map<string, Map<string, NepalLocalLevelRecord>>();
    for (const localLevel of this.dataset.localLevels) {
      this.localLevelByCode.set(localLevel.code, localLevel);
      const list = lByDist.get(localLevel.districtCode) ?? [];
      list.push(localLevel);
      lByDist.set(localLevel.districtCode, list);

      this.indexSearchTerm(
        lSearch,
        localLevel.nameEn,
        localLevel.code,
        localLevel,
      );
      if (localLevel.nameNe) {
        this.indexSearchTerm(
          lSearch,
          localLevel.nameNe,
          localLevel.code,
          localLevel,
        );
      }
      for (const alias of localLevel.aliases) {
        if (alias.isSearchable) {
          this.indexSearchTerm(
            lSearch,
            alias.alias,
            localLevel.code,
            localLevel,
          );
        }
      }
      for (const rename of localLevel.renames) {
        if (rename.isPreviousNameSearchable) {
          this.indexSearchTerm(
            lSearch,
            rename.previousName,
            localLevel.code,
            localLevel,
          );
        }
      }
    }
    for (const [distCode, list] of lByDist) {
      this.localLevelsByDistrict.set(distCode, Object.freeze([...list]));
    }
    for (const [term, map] of lSearch) {
      this.localLevelsBySearchTerm.set(
        term,
        Object.freeze(
          [...map.values()].sort((a, b) => a.code.localeCompare(b.code)),
        ),
      );
    }
  }

  private indexSearchTerm<T>(
    index: Map<string, Map<string, T>>,
    rawTerm: string,
    code: string,
    record: T,
  ): void {
    const term = normalizeAdminLookupTerm(rawTerm);
    if (!term) {
      return;
    }
    let bucket = index.get(term);
    if (!bucket) {
      bucket = new Map<string, T>();
      index.set(term, bucket);
    }
    bucket.set(code, record);
  }
}
