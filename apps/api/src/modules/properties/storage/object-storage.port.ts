export type StorageBucketRole = 'STAGING' | 'MEDIA_VAULT' | 'DOCS_EVIDENCE';

export interface PresignedUploadResult {
  readonly url: string;
  readonly method: 'PUT';
  readonly expiresAt: Date;
  readonly requiredHeaders: Readonly<Record<string, string>>;
}

export interface MultipartUploadInitResult {
  readonly uploadId: string;
  readonly partUrls: readonly {
    readonly partNumber: number;
    readonly url: string;
    readonly expiresAt: Date;
  }[];
}

export interface CompletedPartInput {
  readonly partNumber: number;
  readonly etag: string;
}

export interface ObjectHeadMetadata {
  readonly bucket: string;
  readonly objectKey: string;
  readonly versionId: string;
  readonly etag: string | null;
  readonly contentLength: number;
  readonly contentType: string | null;
}

export interface ObjectCopyResult {
  readonly destinationBucket: string;
  readonly destinationKey: string;
  readonly destinationVersionId: string;
  readonly etag: string | null;
}

export interface ObjectVersionEntry {
  readonly bucket: string;
  readonly objectKey: string;
  readonly versionId: string;
  readonly isDeleteMarker: boolean;
  readonly isLatest: boolean;
  readonly lastModified: Date | null;
  readonly sizeBytes: number | null;
}

export interface ListObjectVersionsCompleteResult {
  readonly bucket: string;
  readonly objectKey: string;
  readonly complete: true;
  readonly entries: readonly ObjectVersionEntry[];
}

export interface ActiveMultipartUploadEntry {
  readonly uploadId: string;
  readonly key: string;
  readonly initiatedAt: Date | null;
}

export interface MultipartUploadPartEntry {
  readonly partNumber: number;
  readonly etag: string | null;
  readonly sizeBytes: number;
}

export interface ListMultipartPartsResult {
  readonly exists: boolean;
  readonly parts: readonly MultipartUploadPartEntry[];
}

export interface BucketObjectLockVerification {
  readonly bucket: string;
  readonly exists: boolean;
  readonly versioningEnabled: boolean;
  readonly objectLockEnabled: boolean;
}

export type ProviderLegalHoldStatus = 'ON' | 'OFF';

export interface DeleteVersionResult {
  readonly deleted: boolean;
  readonly alreadyAbsent: boolean;
  readonly deleteMarkerCreated: boolean;
}

export const OBJECT_STORAGE_PORT = Symbol('OBJECT_STORAGE_PORT');

export interface ObjectStoragePort {
  getBucketName(role: StorageBucketRole): string;

  verifyDocsEvidenceBucketCapabilities(): Promise<BucketObjectLockVerification>;

  verifyBucketExistsAndVersioned(role: StorageBucketRole): Promise<{
    readonly bucket: string;
    readonly exists: boolean;
    readonly versioningEnabled: boolean;
  }>;

  createPresignedStagingPutUrl(params: {
    readonly objectKey: string;
    readonly contentType: string;
    readonly contentLength: number;
    readonly expiresInSeconds?: number;
  }): Promise<PresignedUploadResult>;

  initiateStagingMultipartUpload(params: {
    readonly objectKey: string;
    readonly contentType: string;
    readonly partCount: number;
    readonly expiresInSeconds?: number;
  }): Promise<MultipartUploadInitResult>;

  completeStagingMultipartUpload(params: {
    readonly objectKey: string;
    readonly uploadId: string;
    readonly parts: readonly CompletedPartInput[];
  }): Promise<{ readonly versionId: string; readonly etag: string | null }>;

  abortStagingMultipartUpload(params: {
    readonly objectKey: string;
    readonly uploadId: string;
  }): Promise<void>;

  listActiveMultipartUploads(params: {
    readonly role: StorageBucketRole;
    readonly objectKey: string;
  }): Promise<readonly ActiveMultipartUploadEntry[]>;

  listMultipartUploadParts(params: {
    readonly objectKey: string;
    readonly uploadId: string;
  }): Promise<ListMultipartPartsResult>;

  listBucketObjectVersions(params: {
    readonly role: StorageBucketRole;
    readonly prefix?: string;
    readonly maxKeys?: number;
  }): Promise<readonly ObjectVersionEntry[]>;

  headObject(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId?: string;
    readonly credentialScope?: 'PROCESSOR' | 'LEGAL_HOLD' | 'DELETION';
  }): Promise<ObjectHeadMetadata | null>;

  readExactObjectVersionBytes(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId: string;
    readonly maxBytes: number;
  }): Promise<Buffer>;

  putServerObject(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly body: Buffer;
    readonly contentType: string;
    readonly ifNoneMatch?: boolean;
  }): Promise<{ readonly versionId: string; readonly etag: string | null }>;

  copyExactVersionToDestination(params: {
    readonly sourceBucket: string;
    readonly sourceKey: string;
    readonly sourceVersionId: string;
    readonly sourceEtag?: string | null;
    readonly destinationBucket: string;
    readonly destinationKey: string;
    readonly contentType: string;
  }): Promise<ObjectCopyResult>;

  createPresignedDownloadUrl(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId?: string | null;
    readonly downloadFileName?: string;
    readonly contentDisposition?: 'inline' | 'attachment';
    readonly expiresInSeconds?: number;
  }): Promise<{ readonly url: string; readonly expiresAt: Date }>;

  listObjectVersionsComplete(params: {
    readonly bucket: string;
    readonly objectKey: string;
  }): Promise<ListObjectVersionsCompleteResult>;

  getObjectLegalHold(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId: string;
  }): Promise<ProviderLegalHoldStatus>;

  putObjectLegalHold(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId: string;
    readonly status: ProviderLegalHoldStatus;
  }): Promise<void>;

  deleteExactObjectVersion(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId: string;
  }): Promise<DeleteVersionResult>;
}
