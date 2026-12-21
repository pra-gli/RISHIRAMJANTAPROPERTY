export type LocalLevelCategory =
  | 'METROPOLITAN_CITY'
  | 'SUB_METROPOLITAN_CITY'
  | 'MUNICIPALITY'
  | 'RURAL_MUNICIPALITY';

export type AdminAliasKind =
  | 'OFFICIAL_VARIANT'
  | 'TRANSLITERATION_VARIANT'
  | 'NSO_CENSUS_2021_NAME'
  | 'FORMER_OR_ALTERNATE_NAME';

export type NsoMappingClassification =
  | 'EXACT_MATCH'
  | 'CATEGORY_SUFFIX_NORMALIZED'
  | 'SPELLING_OR_TRANSLITERATION_VARIANT'
  | 'DISTRICT_SPELLING_VARIANT'
  | 'RENAMED_OR_OFFICIAL_VARIANT'
  | 'MULTI_CODE_OR_CASE_ANOMALY_REPAIRED';

export interface SourceProvenance {
  readonly sourceId: string;
  readonly sourceName: string;
  readonly sourceUrl: string;
  readonly publisher: string;
  readonly sourceVersion: string | null;
  readonly publicationDate: string | null;
  readonly retrievalDate: string;
  readonly verificationDate: string;
  readonly notes: string;
}

export interface AdminAliasEntry {
  readonly alias: string;
  readonly kind: AdminAliasKind;
  readonly language: 'en' | 'ne';
  readonly sourceRef: string;
  readonly isSearchable: boolean;
  readonly effectiveDate: string | null;
}

export interface AdminRenameMetadata {
  readonly previousName: string;
  readonly currentCanonicalName: string;
  readonly effectiveDate: string | null;
  readonly sourceRef: string;
  readonly isPreviousNameSearchable: boolean;
  readonly directionNote: string;
}

export interface NepalProvinceRecord {
  readonly code: string;
  readonly nameEn: string;
  readonly nameNe: string | null;
  readonly aliases: readonly AdminAliasEntry[];
  readonly provenance: SourceProvenance;
}

export interface NepalDistrictRecord {
  readonly code: string;
  readonly provinceCode: string;
  readonly nameEn: string;
  readonly nameNe: string | null;
  readonly nsoDistrictCode2021: string;
  readonly aliases: readonly AdminAliasEntry[];
  readonly provenance: readonly SourceProvenance[];
}

export interface NsoLocalLevelEvidence {
  readonly provinceCode: string;
  readonly nsoDistrictCode2021: string;
  readonly nsoDistrictName: string;
  readonly rawLocalCodes: readonly string[];
  readonly nsoRawNames: readonly string[];
  readonly sourceFile: string;
  readonly wardRowsVerified: number;
  readonly wardRange: string;
  readonly mappingType: NsoMappingClassification;
  readonly manualCorrections: readonly string[];
}

export interface NepalLocalLevelRecord {
  readonly code: string;
  readonly districtCode: string;
  readonly provinceCode: string;
  readonly nameEn: string;
  readonly nameNe: string | null;
  readonly category: LocalLevelCategory;
  readonly wardCount: number;
  readonly nsoCensus2021: NsoLocalLevelEvidence;
  readonly aliases: readonly AdminAliasEntry[];
  readonly renames: readonly AdminRenameMetadata[];
  readonly provenance: readonly SourceProvenance[];
}

export interface MappingAnomalyAuditEntry {
  readonly mohfsLocalCode: string;
  readonly provinceCode: string;
  readonly districtCode: string;
  readonly districtNameEn: string;
  readonly canonicalNameEn: string;
  readonly nsoSourceFile: string;
  readonly originalNsoValues: {
    readonly districtCode: string;
    readonly rawLocalCodes: readonly string[];
    readonly districtNames: readonly string[];
    readonly localNames: readonly string[];
    readonly wardNumbersCount: number;
  };
  readonly normalizedValues: {
    readonly districtNameNormalized: string;
    readonly localNameNormalized: string;
  };
  readonly reasonForMapping: string;
  readonly manualCorrection: string;
  readonly verificationEvidence: string;
}

export interface UnavailablePrimarySourceNotice {
  readonly sourceName: string;
  readonly intendedUrl: string;
  readonly status: 'UNREACHABLE_DURING_IMPLEMENTATION';
  readonly failureSummary: string;
  readonly fallbackAuthorized: boolean;
  readonly fallbackNote: string;
}

export interface NepalAdminDatasetMetadata {
  readonly datasetId: string;
  readonly datasetVersion: string;
  readonly publicationStatus: 'PROVISIONAL_FALLBACK_VERIFIED';
  readonly retrievalDate: string;
  readonly verificationDate: string;
  readonly generationDate: string;
  readonly hierarchySource: SourceProvenance;
  readonly wardCountFallbackSource: SourceProvenance;
  readonly aggregateCrossCheckSource: SourceProvenance;
  readonly unavailablePrimarySource: UnavailablePrimarySourceNotice;
  readonly expectedTotals: {
    readonly provinces: number;
    readonly districts: number;
    readonly localLevels: number;
    readonly totalWards: number;
  };
  readonly mappingMethodology: string;
  readonly knownSourceInconsistencies: readonly string[];
  readonly limitations: readonly string[];
}

export interface ResolvedAdministrativeHierarchy {
  readonly province: NepalProvinceRecord;
  readonly district: NepalDistrictRecord;
  readonly localLevel: NepalLocalLevelRecord;
  readonly validWardRange: {
    readonly min: 1;
    readonly max: number;
  };
}

export interface NepalAdminCatalogDataset {
  readonly metadata: NepalAdminDatasetMetadata;
  readonly provinces: readonly NepalProvinceRecord[];
  readonly districts: readonly NepalDistrictRecord[];
  readonly localLevels: readonly NepalLocalLevelRecord[];
  readonly mappingAuditAnomalies: readonly MappingAnomalyAuditEntry[];
}
