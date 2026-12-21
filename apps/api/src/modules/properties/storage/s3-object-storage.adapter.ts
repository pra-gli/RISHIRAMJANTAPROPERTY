import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectLockConfigurationCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  GetObjectLegalHoldCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectVersionsCommand,
  ListPartsCommand,
  PutObjectCommand,
  PutObjectLegalHoldCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  Inject,
  Injectable,
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  ActiveMultipartUploadEntry,
  BucketObjectLockVerification,
  CompletedPartInput,
  DeleteVersionResult,
  ListMultipartPartsResult,
  ListObjectVersionsCompleteResult,
  MultipartUploadInitResult,
  MultipartUploadPartEntry,
  ObjectCopyResult,
  ObjectHeadMetadata,
  ObjectStoragePort,
  ObjectVersionEntry,
  PresignedUploadResult,
  ProviderLegalHoldStatus,
  StorageBucketRole,
} from './object-storage.port.js';

interface ScopedCredentials {
  readonly accessKey: string;
  readonly secretKey: string;
}

@Injectable()
export class S3ObjectStorageAdapter implements ObjectStoragePort {
  private readonly endpoint: string;
  private readonly region: string;
  private readonly forcePathStyle: boolean;
  private readonly stagingBucket: string;
  private readonly mediaBucket: string;
  private readonly docsBucket: string;
  private readonly providerTimeoutMs: number;
  private readonly defaultUploadTtlSec: number;
  private readonly defaultDownloadTtlSec: number;

  private readonly creds: {
    readonly uploadSigner: ScopedCredentials;
    readonly runtimeReader: ScopedCredentials;
    readonly processor: ScopedCredentials;
    readonly legalHoldSync: ScopedCredentials;
    readonly deletionReconciler: ScopedCredentials;
  };

  private readonly clients = new Map<string, S3Client>();

  constructor(@Inject(ConfigService) configService: ConfigService) {
    this.endpoint =
      configService.get<string>('storage.endpoint') || 'http://127.0.0.1:9000';
    this.region = configService.get<string>('storage.region') || 'us-east-1';
    this.forcePathStyle =
      configService.get<boolean>('storage.forcePathStyle') ?? true;
    this.stagingBucket =
      configService.get<string>('storage.stagingBucket') || 'rrjp-staging';
    this.mediaBucket =
      configService.get<string>('storage.mediaBucket') || 'rrjp-media-vault';
    this.docsBucket =
      configService.get<string>('storage.docsBucket') || 'rrjp-docs-evidence';
    this.providerTimeoutMs =
      configService.get<number>('storage.providerTimeoutMs') ?? 5000;
    this.defaultUploadTtlSec =
      configService.get<number>('storage.presignedUploadTtlSeconds') ?? 900;
    this.defaultDownloadTtlSec =
      configService.get<number>('storage.presignedDownloadTtlSeconds') ?? 120;

    this.creds = {
      uploadSigner: configService.get<ScopedCredentials>(
        'storage.uploadSigner',
      ) ?? { accessKey: '', secretKey: '' },
      runtimeReader: configService.get<ScopedCredentials>(
        'storage.runtimeReader',
      ) ?? { accessKey: '', secretKey: '' },
      processor: configService.get<ScopedCredentials>('storage.processor') ?? {
        accessKey: '',
        secretKey: '',
      },
      legalHoldSync: configService.get<ScopedCredentials>(
        'storage.legalHoldSync',
      ) ?? { accessKey: '', secretKey: '' },
      deletionReconciler: configService.get<ScopedCredentials>(
        'storage.deletionReconciler',
      ) ?? { accessKey: '', secretKey: '' },
    };
  }

  getBucketName(role: StorageBucketRole): string {
    switch (role) {
      case 'STAGING':
        return this.stagingBucket;
      case 'MEDIA_VAULT':
        return this.mediaBucket;
      case 'DOCS_EVIDENCE':
        return this.docsBucket;
    }
  }

  private getClient(
    scope:
      | 'uploadSigner'
      | 'runtimeReader'
      | 'processor'
      | 'legalHoldSync'
      | 'deletionReconciler',
  ): S3Client {
    const existing = this.clients.get(scope);
    if (existing) {
      return existing;
    }

    const cred = this.creds[scope];
    if (!cred.accessKey || !cred.secretKey) {
      throw new ServiceUnavailableException(
        `Object storage credentials for scope "${scope}" are not configured.`,
      );
    }

    const client = new S3Client({
      endpoint: this.endpoint,
      region: this.region,
      forcePathStyle: this.forcePathStyle,
      credentials: {
        accessKeyId: cred.accessKey,
        secretAccessKey: cred.secretKey,
      },
    });
    this.clients.set(scope, client);
    return client;
  }

  private withTimeout(): AbortSignal {
    return AbortSignal.timeout(this.providerTimeoutMs);
  }

  async verifyDocsEvidenceBucketCapabilities(): Promise<BucketObjectLockVerification> {
    const bucket = this.docsBucket;
    const client = this.getClient('legalHoldSync');

    try {
      const [verRes, lockRes] = await Promise.all([
        client.send(new GetBucketVersioningCommand({ Bucket: bucket }), {
          abortSignal: this.withTimeout(),
        }),
        client.send(new GetObjectLockConfigurationCommand({ Bucket: bucket }), {
          abortSignal: this.withTimeout(),
        }),
      ]);

      return {
        bucket,
        exists: true,
        versioningEnabled: verRes.Status === 'Enabled',
        objectLockEnabled:
          lockRes.ObjectLockConfiguration?.ObjectLockEnabled === 'Enabled',
      };
    } catch (error) {
      if (isNotFoundS3Error(error)) {
        return {
          bucket,
          exists: false,
          versioningEnabled: false,
          objectLockEnabled: false,
        };
      }
      throw new ServiceUnavailableException(
        `Failed to verify Object Lock capabilities on ${bucket}: ${extractSafeError(error)}`,
      );
    }
  }

  async verifyBucketExistsAndVersioned(role: StorageBucketRole): Promise<{
    readonly bucket: string;
    readonly exists: boolean;
    readonly versioningEnabled: boolean;
  }> {
    const bucket = this.getBucketName(role);
    const scope =
      role === 'DOCS_EVIDENCE' ? 'legalHoldSync' : 'deletionReconciler';
    const client = this.getClient(scope);
    try {
      const res = await client.send(
        new GetBucketVersioningCommand({ Bucket: bucket }),
        { abortSignal: this.withTimeout() },
      );
      return {
        bucket,
        exists: true,
        versioningEnabled: res.Status === 'Enabled',
      };
    } catch (error) {
      if (isNotFoundS3Error(error)) {
        return { bucket, exists: false, versioningEnabled: false };
      }
      throw new ServiceUnavailableException(
        `Failed to inspect bucket versioning for ${bucket}: ${extractSafeError(error)}`,
      );
    }
  }

  async createPresignedStagingPutUrl(params: {
    readonly objectKey: string;
    readonly contentType: string;
    readonly contentLength: number;
    readonly expiresInSeconds?: number;
  }): Promise<PresignedUploadResult> {
    const client = this.getClient('uploadSigner');
    const ttl = params.expiresInSeconds ?? this.defaultUploadTtlSec;
    const cmd = new PutObjectCommand({
      Bucket: this.stagingBucket,
      Key: params.objectKey,
      ContentType: params.contentType,
      ContentLength: params.contentLength,
    });

    const url = await getSignedUrl(client, cmd, {
      expiresIn: ttl,
      signableHeaders: new Set(['content-type', 'content-length', 'host']),
    });
    const expiresAt = new Date(Date.now() + ttl * 1000);

    return {
      url,
      method: 'PUT',
      expiresAt,
      requiredHeaders: {
        'Content-Type': params.contentType,
        'Content-Length': String(params.contentLength),
      },
    };
  }

  async initiateStagingMultipartUpload(params: {
    readonly objectKey: string;
    readonly contentType: string;
    readonly partCount: number;
    readonly expiresInSeconds?: number;
  }): Promise<MultipartUploadInitResult> {
    const signerClient = this.getClient('uploadSigner');
    const ttl = params.expiresInSeconds ?? this.defaultUploadTtlSec;

    const createRes = await signerClient.send(
      new CreateMultipartUploadCommand({
        Bucket: this.stagingBucket,
        Key: params.objectKey,
        ContentType: params.contentType,
      }),
      { abortSignal: this.withTimeout() },
    );

    if (!createRes.UploadId) {
      throw new ServiceUnavailableException(
        'Object storage did not return multipart UploadId.',
      );
    }

    const expiresAt = new Date(Date.now() + ttl * 1000);
    const partUrls: Array<{
      readonly partNumber: number;
      readonly url: string;
      readonly expiresAt: Date;
    }> = [];

    for (let partNumber = 1; partNumber <= params.partCount; partNumber += 1) {
      const partCmd = new UploadPartCommand({
        Bucket: this.stagingBucket,
        Key: params.objectKey,
        UploadId: createRes.UploadId,
        PartNumber: partNumber,
      });
      const url = await getSignedUrl(signerClient, partCmd, { expiresIn: ttl });
      partUrls.push({ partNumber, url, expiresAt });
    }

    return {
      uploadId: createRes.UploadId,
      partUrls,
    };
  }

  async completeStagingMultipartUpload(params: {
    readonly objectKey: string;
    readonly uploadId: string;
    readonly parts: readonly CompletedPartInput[];
  }): Promise<{ readonly versionId: string; readonly etag: string | null }> {
    const client = this.getClient('uploadSigner');
    const sortedParts = [...params.parts]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((p) => ({
        PartNumber: p.partNumber,
        ETag: p.etag,
      }));

    const res = await client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.stagingBucket,
        Key: params.objectKey,
        UploadId: params.uploadId,
        MultipartUpload: { Parts: sortedParts },
      }),
      { abortSignal: this.withTimeout() },
    );

    return {
      versionId: normalizeVersionId(res.VersionId),
      etag: normalizeEtag(res.ETag),
    };
  }

  async abortStagingMultipartUpload(params: {
    readonly objectKey: string;
    readonly uploadId: string;
  }): Promise<void> {
    const client = this.getClient('deletionReconciler');
    try {
      await client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.stagingBucket,
          Key: params.objectKey,
          UploadId: params.uploadId,
        }),
        { abortSignal: this.withTimeout() },
      );
    } catch (error) {
      if (isNotFoundS3Error(error) || isNoSuchUploadError(error)) {
        return;
      }
      throw new ServiceUnavailableException(
        `Failed to abort multipart upload: ${extractSafeError(error)}`,
      );
    }
  }

  async listActiveMultipartUploads(params: {
    readonly role: StorageBucketRole;
    readonly objectKey: string;
  }): Promise<readonly ActiveMultipartUploadEntry[]> {
    const bucket = this.getBucketName(params.role);
    const client = this.getClient('deletionReconciler');
    const entries: ActiveMultipartUploadEntry[] = [];
    let keyMarker: string | undefined;
    let uploadIdMarker: string | undefined;

    for (let page = 0; page < 50; page += 1) {
      const res = await client.send(
        new ListMultipartUploadsCommand({
          Bucket: bucket,
          Prefix: params.objectKey,
          KeyMarker: keyMarker,
          UploadIdMarker: uploadIdMarker,
        }),
        { abortSignal: this.withTimeout() },
      );

      for (const u of res.Uploads ?? []) {
        if (u.Key === params.objectKey && u.UploadId) {
          entries.push({
            uploadId: u.UploadId,
            key: u.Key,
            initiatedAt: u.Initiated ?? null,
          });
        }
      }

      if (!res.IsTruncated) {
        return entries;
      }
      if (!res.NextKeyMarker && !res.NextUploadIdMarker) {
        throw new ServiceUnavailableException(
          'Malformed truncated ListMultipartUploads response from provider.',
        );
      }
      keyMarker = res.NextKeyMarker;
      uploadIdMarker = res.NextUploadIdMarker;
    }

    throw new ServiceUnavailableException(
      'Exceeded bounded ListMultipartUploads pagination limit.',
    );
  }

  async listMultipartUploadParts(params: {
    readonly objectKey: string;
    readonly uploadId: string;
  }): Promise<ListMultipartPartsResult> {
    const client = this.getClient('deletionReconciler');
    const parts: MultipartUploadPartEntry[] = [];
    let partNumberMarker: string | undefined;

    for (let page = 0; page < 50; page += 1) {
      try {
        const res = await client.send(
          new ListPartsCommand({
            Bucket: this.stagingBucket,
            Key: params.objectKey,
            UploadId: params.uploadId,
            PartNumberMarker: partNumberMarker,
          }),
          { abortSignal: this.withTimeout() },
        );

        for (const p of res.Parts ?? []) {
          if (p.PartNumber !== undefined) {
            parts.push({
              partNumber: p.PartNumber,
              etag: normalizeEtag(p.ETag),
              sizeBytes: p.Size ?? 0,
            });
          }
        }

        if (!res.IsTruncated) {
          return { exists: true, parts };
        }
        if (!res.NextPartNumberMarker) {
          throw new ServiceUnavailableException(
            'Malformed truncated ListParts response from provider.',
          );
        }
        partNumberMarker = res.NextPartNumberMarker;
      } catch (error) {
        if (isNoSuchUploadError(error) || isNotFoundS3Error(error)) {
          return { exists: false, parts: [] };
        }
        throw new ServiceUnavailableException(
          `Failed to list multipart upload parts: ${extractSafeError(error)}`,
        );
      }
    }

    throw new ServiceUnavailableException(
      'Exceeded bounded ListParts pagination limit.',
    );
  }

  async listBucketObjectVersions(params: {
    readonly role: StorageBucketRole;
    readonly prefix?: string;
    readonly maxKeys?: number;
  }): Promise<readonly ObjectVersionEntry[]> {
    const bucket = this.getBucketName(params.role);
    const client = this.getClient('deletionReconciler');
    const entries: ObjectVersionEntry[] = [];
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    const seenMarkers = new Set<string>();
    const maxEntries = params.maxKeys ?? 1000;

    for (let page = 0; page < 50; page += 1) {
      const res = await client.send(
        new ListObjectVersionsCommand({
          Bucket: bucket,
          ...(params.prefix ? { Prefix: params.prefix } : {}),
          KeyMarker: keyMarker,
          VersionIdMarker: versionIdMarker,
        }),
        { abortSignal: this.withTimeout() },
      );

      for (const v of res.Versions ?? []) {
        if (v.Key) {
          entries.push({
            bucket,
            objectKey: v.Key,
            versionId: normalizeVersionId(v.VersionId),
            isDeleteMarker: false,
            isLatest: v.IsLatest ?? false,
            lastModified: v.LastModified ?? null,
            sizeBytes: v.Size ?? null,
          });
        }
      }

      for (const dm of res.DeleteMarkers ?? []) {
        if (dm.Key) {
          entries.push({
            bucket,
            objectKey: dm.Key,
            versionId: normalizeVersionId(dm.VersionId),
            isDeleteMarker: true,
            isLatest: dm.IsLatest ?? false,
            lastModified: dm.LastModified ?? null,
            sizeBytes: null,
          });
        }
      }

      if (!res.IsTruncated || entries.length >= maxEntries) {
        return entries.slice(0, maxEntries);
      }
      if (!res.NextKeyMarker) {
        throw new ServiceUnavailableException(
          'Malformed truncated ListObjectVersions bucket response.',
        );
      }
      const nextToken = `${res.NextKeyMarker}\0${res.NextVersionIdMarker ?? ''}`;
      if (seenMarkers.has(nextToken)) {
        throw new ServiceUnavailableException(
          'Looping ListObjectVersions bucket pagination marker.',
        );
      }
      seenMarkers.add(nextToken);
      keyMarker = res.NextKeyMarker;
      versionIdMarker = res.NextVersionIdMarker;
    }

    return entries;
  }

  async headObject(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId?: string;
    readonly credentialScope?: 'PROCESSOR' | 'LEGAL_HOLD' | 'DELETION';
  }): Promise<ObjectHeadMetadata | null> {
    const scopeMap = {
      PROCESSOR: 'processor',
      LEGAL_HOLD: 'legalHoldSync',
      DELETION: 'deletionReconciler',
    } as const;
    const client = this.getClient(
      scopeMap[params.credentialScope ?? 'PROCESSOR'],
    );
    try {
      const res = await client.send(
        new HeadObjectCommand({
          Bucket: params.bucket,
          Key: params.objectKey,
          ...(params.versionId && params.versionId !== 'null'
            ? { VersionId: params.versionId }
            : {}),
        }),
        { abortSignal: this.withTimeout() },
      );
      return {
        bucket: params.bucket,
        objectKey: params.objectKey,
        versionId: normalizeVersionId(res.VersionId),
        etag: normalizeEtag(res.ETag),
        contentLength: res.ContentLength ?? 0,
        contentType: res.ContentType ?? null,
      };
    } catch (error) {
      if (isNotFoundS3Error(error)) {
        return null;
      }
      throw new ServiceUnavailableException(
        `Failed to inspect object metadata: ${extractSafeError(error)}`,
      );
    }
  }

  async readExactObjectVersionBytes(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId: string;
    readonly maxBytes: number;
  }): Promise<Buffer> {
    const client = this.getClient('processor');
    const res = await client.send(
      new GetObjectCommand({
        Bucket: params.bucket,
        Key: params.objectKey,
        ...(params.versionId !== 'null' ? { VersionId: params.versionId } : {}),
      }),
      { abortSignal: this.withTimeout() },
    );

    if (
      res.ContentLength !== undefined &&
      res.ContentLength > params.maxBytes
    ) {
      throw new ServiceUnavailableException(
        `Object exceeds bounded read size (${params.maxBytes} bytes).`,
      );
    }

    if (!res.Body) {
      throw new ServiceUnavailableException('Empty object body from storage.');
    }

    const chunks: Buffer[] = [];
    let total = 0;
    const stream = res.Body as AsyncIterable<Uint8Array>;
    for await (const chunk of stream) {
      const buf = Buffer.from(chunk);
      total += buf.byteLength;
      if (total > params.maxBytes) {
        throw new ServiceUnavailableException(
          `Streamed object exceeded bounded limit (${params.maxBytes} bytes).`,
        );
      }
      chunks.push(buf);
    }

    return Buffer.concat(chunks, total);
  }

  async putServerObject(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly body: Buffer;
    readonly contentType: string;
    readonly ifNoneMatch?: boolean;
  }): Promise<{ readonly versionId: string; readonly etag: string | null }> {
    if (params.bucket === this.stagingBucket) {
      throw new InternalServerErrorException(
        'Server derivative puts must target private vault buckets.',
      );
    }

    const client = this.getClient('processor');
    const res = await client.send(
      new PutObjectCommand({
        Bucket: params.bucket,
        Key: params.objectKey,
        Body: params.body,
        ContentType: params.contentType,
        ContentLength: params.body.byteLength,
        ...(params.ifNoneMatch ? { IfNoneMatch: '*' } : {}),
      }),
      { abortSignal: this.withTimeout() },
    );

    return {
      versionId: normalizeVersionId(res.VersionId),
      etag: normalizeEtag(res.ETag),
    };
  }

  async copyExactVersionToDestination(params: {
    readonly sourceBucket: string;
    readonly sourceKey: string;
    readonly sourceVersionId: string;
    readonly sourceEtag?: string | null;
    readonly destinationBucket: string;
    readonly destinationKey: string;
    readonly contentType: string;
  }): Promise<ObjectCopyResult> {
    if (params.destinationBucket === this.stagingBucket) {
      throw new InternalServerErrorException(
        'Server promotion destination cannot be staging bucket.',
      );
    }

    const client = this.getClient('processor');
    const encodedKey = params.sourceKey
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const versionSuffix =
      params.sourceVersionId && params.sourceVersionId !== 'null'
        ? `?versionId=${encodeURIComponent(params.sourceVersionId)}`
        : '';

    const res = await client.send(
      new CopyObjectCommand({
        Bucket: params.destinationBucket,
        Key: params.destinationKey,
        CopySource: `${params.sourceBucket}/${encodedKey}${versionSuffix}`,
        ...(params.sourceEtag ? { CopySourceIfMatch: params.sourceEtag } : {}),
        ContentType: params.contentType,
        MetadataDirective: 'REPLACE',
      }),
      { abortSignal: this.withTimeout() },
    );

    return {
      destinationBucket: params.destinationBucket,
      destinationKey: params.destinationKey,
      destinationVersionId: normalizeVersionId(res.VersionId),
      etag: normalizeEtag(res.CopyObjectResult?.ETag),
    };
  }

  async createPresignedDownloadUrl(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId?: string | null;
    readonly downloadFileName?: string;
    readonly contentDisposition?: 'inline' | 'attachment';
    readonly expiresInSeconds?: number;
  }): Promise<{ readonly url: string; readonly expiresAt: Date }> {
    if (params.bucket === this.stagingBucket) {
      throw new InternalServerErrorException(
        'Staging objects must never be served directly via download URLs.',
      );
    }

    const client = this.getClient('runtimeReader');
    const ttl = params.expiresInSeconds ?? this.defaultDownloadTtlSec;
    const dispositionType = params.contentDisposition ?? 'attachment';
    const safeFileName = (params.downloadFileName ?? 'document')
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .slice(0, 120);

    const cmd = new GetObjectCommand({
      Bucket: params.bucket,
      Key: params.objectKey,
      ...(params.versionId && params.versionId !== 'null'
        ? { VersionId: params.versionId }
        : {}),
      ResponseContentDisposition: `${dispositionType}; filename="${safeFileName}"`,
    });

    const url = await getSignedUrl(client, cmd, { expiresIn: ttl });
    return {
      url,
      expiresAt: new Date(Date.now() + ttl * 1000),
    };
  }

  async listObjectVersionsComplete(params: {
    readonly bucket: string;
    readonly objectKey: string;
  }): Promise<ListObjectVersionsCompleteResult> {
    const scope =
      params.bucket === this.docsBucket
        ? 'legalHoldSync'
        : 'deletionReconciler';
    // Deletion enumerator needs all 3 buckets; use deletionReconciler for cross-bucket enumeration
    const client =
      scope === 'legalHoldSync' && params.bucket === this.docsBucket
        ? this.getClient('deletionReconciler')
        : this.getClient('deletionReconciler');

    const entries: ObjectVersionEntry[] = [];
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    const seenMarkers = new Set<string>();

    for (let page = 0; page < 100; page += 1) {
      const res = await client.send(
        new ListObjectVersionsCommand({
          Bucket: params.bucket,
          Prefix: params.objectKey,
          KeyMarker: keyMarker,
          VersionIdMarker: versionIdMarker,
        }),
        { abortSignal: this.withTimeout() },
      );

      for (const v of res.Versions ?? []) {
        if (v.Key !== params.objectKey) {
          continue;
        }
        entries.push({
          bucket: params.bucket,
          objectKey: v.Key,
          versionId: normalizeVersionId(v.VersionId),
          isDeleteMarker: false,
          isLatest: v.IsLatest ?? false,
          lastModified: v.LastModified ?? null,
          sizeBytes: v.Size ?? null,
        });
      }

      for (const dm of res.DeleteMarkers ?? []) {
        if (dm.Key !== params.objectKey) {
          continue;
        }
        entries.push({
          bucket: params.bucket,
          objectKey: dm.Key,
          versionId: normalizeVersionId(dm.VersionId),
          isDeleteMarker: true,
          isLatest: dm.IsLatest ?? false,
          lastModified: dm.LastModified ?? null,
          sizeBytes: null,
        });
      }

      if (!res.IsTruncated) {
        return {
          bucket: params.bucket,
          objectKey: params.objectKey,
          complete: true,
          entries,
        };
      }

      if (!res.NextKeyMarker) {
        throw new ServiceUnavailableException(
          'Malformed truncated ListObjectVersions response: missing NextKeyMarker.',
        );
      }

      const markerSig = `${res.NextKeyMarker}::${res.NextVersionIdMarker ?? ''}`;
      if (seenMarkers.has(markerSig)) {
        throw new ServiceUnavailableException(
          'Malformed truncated ListObjectVersions response: pagination marker repeated.',
        );
      }
      seenMarkers.add(markerSig);
      keyMarker = res.NextKeyMarker;
      versionIdMarker = res.NextVersionIdMarker;
    }

    throw new ServiceUnavailableException(
      'Exceeded bounded ListObjectVersions pagination limit.',
    );
  }

  async getObjectLegalHold(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId: string;
  }): Promise<ProviderLegalHoldStatus> {
    if (params.bucket !== this.docsBucket) {
      throw new InternalServerErrorException(
        'Provider Object Legal Hold applies exclusively to docs-evidence bucket.',
      );
    }

    const client = this.getClient('legalHoldSync');
    try {
      const res = await client.send(
        new GetObjectLegalHoldCommand({
          Bucket: params.bucket,
          Key: params.objectKey,
          ...(params.versionId !== 'null'
            ? { VersionId: params.versionId }
            : {}),
        }),
        { abortSignal: this.withTimeout() },
      );

      return res.LegalHold?.Status === 'ON' ? 'ON' : 'OFF';
    } catch (error) {
      if (isLegalHoldNotSetError(error)) {
        return 'OFF';
      }
      throw new ServiceUnavailableException(
        `GetObjectLegalHold failed: ${extractSafeError(error)}`,
      );
    }
  }

  async putObjectLegalHold(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId: string;
    readonly status: ProviderLegalHoldStatus;
  }): Promise<void> {
    if (params.bucket !== this.docsBucket) {
      throw new InternalServerErrorException(
        'Provider Object Legal Hold applies exclusively to docs-evidence bucket.',
      );
    }

    const client = this.getClient('legalHoldSync');
    await client.send(
      new PutObjectLegalHoldCommand({
        Bucket: params.bucket,
        Key: params.objectKey,
        ...(params.versionId !== 'null' ? { VersionId: params.versionId } : {}),
        LegalHold: { Status: params.status },
      }),
      { abortSignal: this.withTimeout() },
    );
  }

  async deleteExactObjectVersion(params: {
    readonly bucket: string;
    readonly objectKey: string;
    readonly versionId: string;
  }): Promise<DeleteVersionResult> {
    const client = this.getClient('deletionReconciler');
    try {
      const res = await client.send(
        new DeleteObjectCommand({
          Bucket: params.bucket,
          Key: params.objectKey,
          ...(params.versionId !== 'null'
            ? { VersionId: params.versionId }
            : {}),
        }),
        { abortSignal: this.withTimeout() },
      );
      return {
        deleted: true,
        alreadyAbsent: false,
        deleteMarkerCreated: Boolean(res.DeleteMarker),
      };
    } catch (error) {
      if (isNotFoundS3Error(error)) {
        return {
          deleted: true,
          alreadyAbsent: true,
          deleteMarkerCreated: false,
        };
      }
      throw error;
    }
  }
}

function normalizeVersionId(versionId?: string | null): string {
  const trimmed = versionId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : 'null';
}

function normalizeEtag(etag?: string | null): string | null {
  return etag ? etag.replace(/"/g, '') : null;
}

function extractSafeError(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown provider error';
}

function isNotFoundS3Error(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    err.$metadata?.httpStatusCode === 404 ||
    err.name === 'NotFound' ||
    err.name === 'NoSuchKey' ||
    err.name === 'NoSuchBucket' ||
    err.name === 'NoSuchVersion' ||
    err.Code === 'NoSuchKey' ||
    err.Code === 'NoSuchVersion' ||
    err.Code === 'NoSuchBucket'
  );
}

function isNoSuchUploadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as { name?: string; Code?: string };
  return err.name === 'NoSuchUpload' || err.Code === 'NoSuchUpload';
}

function isLegalHoldNotSetError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    err.$metadata?.httpStatusCode === 404 ||
    err.name === 'ObjectLockConfigurationNotFoundError' ||
    err.Code === 'ObjectLockConfigurationNotFoundError'
  );
}
