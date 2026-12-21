import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  DocumentVerificationStatus,
  FileScanStatus,
  MediaModerationStatus,
  MediaProcessingStatus,
  PropertyDocumentType,
  PropertyMediaType,
  TransactionStatus,
  UploadSessionStatus,
  UploadTargetKind,
} from '../../../generated/prisma/enums.js';
import { AuditService } from '../../audit/audit.service.js';
import type { RequestMeta } from '../../auth/auth.service.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import type {
  AbortUploadSessionDto,
  ArchiveOrDeleteAssetDto,
  CompleteUploadSessionDto,
  CreateUploadSessionDto,
  ModerateMediaDto,
  SafePropertyDocumentDto,
  SafePropertyMediaDto,
  UpdateMediaMetadataDto,
  VerifyDocumentDto,
} from '../dto/media-document.dto.js';
import { PropertyAccessPolicy } from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import { PublicVisibilityPolicy } from '../policies/public-visibility.policy.js';
import {
  buildPropertyTransitionResetData,
  finalizeMaterialEditTransitionSideEffects,
} from '../policies/property-mutation-effects.js';
import {
  assertUuid,
  lockPropertyForLifecycle,
  normalizeOptionalText,
  normalizeRequiredText,
} from '../policies/property-readiness.helper.js';
import {
  AsyncSemaphore,
  throwIfAborted,
} from '../processing/bounded-worker.util.js';
import { DocumentProcessorService } from '../processing/document-processor.service.js';
import { MediaProcessorService } from '../processing/media-processor.service.js';
import {
  STAGE34_PROVISIONAL_LIMITS,
  Stage34RetentionPolicyService,
} from '../processing/retention-policy.js';
import {
  OBJECT_STORAGE_PORT,
  type CompletedPartInput,
  type ObjectStoragePort,
} from '../storage/object-storage.port.js';

const COMPLETED_DEAL_STATUSES = new Set<TransactionStatus>([
  TransactionStatus.SOLD,
  TransactionStatus.LEASED,
]);

const ALLOWED_MEDIA_DECLARED_MIMES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const ALLOWED_DOC_DECLARED_MIMES = new Set<string>([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const SENSITIVE_CITIZENSHIP_TYPES = new Set<PropertyDocumentType>([
  PropertyDocumentType.CITIZENSHIP_ID,
]);

const CLOCK_SKEW_GRACE_MS = 30_000;

export function toSafeMediaDto(row: {
  id: string;
  propertyId: string;
  mediaType: PropertyMediaType;
  mimeType: string;
  fileSizeBytes: number;
  widthPx: number | null;
  heightPx: number | null;
  scanStatus: FileScanStatus;
  processingStatus: MediaProcessingStatus;
  moderationStatus: MediaModerationStatus;
  exifStripped: boolean;
  isCover: boolean;
  sortOrder: number;
  altText: string | null;
  sanitizedObjectKey: string | null;
  cleanObjectKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}): SafePropertyMediaDto {
  return {
    id: row.id,
    propertyId: row.propertyId,
    mediaType: row.mediaType,
    mimeType: row.mimeType,
    fileSizeBytes: row.fileSizeBytes,
    widthPx: row.widthPx,
    heightPx: row.heightPx,
    scanStatus: row.scanStatus,
    processingStatus: row.processingStatus,
    moderationStatus: row.moderationStatus,
    exifStripped: row.exifStripped,
    isCover: row.isCover,
    sortOrder: row.sortOrder,
    altText: row.altText,
    hasSanitizedAsset: Boolean(row.cleanObjectKey || row.sanitizedObjectKey),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toSafeDocumentDto(row: {
  id: string;
  propertyId: string;
  documentType: PropertyDocumentType;
  title: string;
  documentNumber: string | null;
  issuedDate: Date | null;
  issuingOffice: string | null;
  mimeType: string;
  fileSizeBytes: number;
  pageCount: number | null;
  scanStatus: FileScanStatus;
  cdrApplied: boolean;
  verificationStatus: DocumentVerificationStatus;
  derivedSanitizedObjectKey: string | null;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
}): SafePropertyDocumentDto {
  return {
    id: row.id,
    propertyId: row.propertyId,
    documentType: row.documentType,
    title: row.title,
    documentNumber: row.documentNumber,
    issuedDate: row.issuedDate
      ? row.issuedDate.toISOString().slice(0, 10)
      : null,
    issuingOffice: row.issuingOffice,
    mimeType: row.mimeType,
    fileSizeBytes: row.fileSizeBytes,
    pageCount: row.pageCount,
    scanStatus: row.scanStatus,
    cdrApplied: row.cdrApplied,
    verificationStatus: row.verificationStatus,
    hasSanitizedDerivative: Boolean(row.derivedSanitizedObjectKey),
    isArchived: row.isArchived,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class PropertyUploadMediaService implements OnModuleDestroy {
  private readonly logger = new Logger(PropertyUploadMediaService.name);
  private readonly presignedUploadTtlSeconds: number;
  private readonly presignedDownloadTtlSeconds: number;
  private readonly schedulerEnabled: boolean;
  private readonly uploadPromotionLeaseMs: number;
  private readonly uploadPromotionMaxAttempts: number;
  private readonly mediaProcessingTimeoutMs: number;
  private readonly pdfCdrTimeoutMs: number;
  private readonly workerSemaphore: AsyncSemaphore;
  private readonly shutdownController = new AbortController();
  private readonly inFlightWorkers = new Set<Promise<unknown>>();
  private readonly publicVisibilityPolicy: PublicVisibilityPolicy;
  private readonly pendingMultipartParts = new Map<
    string,
    readonly CompletedPartInput[]
  >();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) configService: ConfigService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(PropertyAccessPolicy)
    private readonly accessPolicy: PropertyAccessPolicy,
    @Inject(PropertyLifecyclePolicy)
    private readonly lifecyclePolicy: PropertyLifecyclePolicy,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly storage: ObjectStoragePort,
    @Inject(MediaProcessorService)
    private readonly mediaProcessor: MediaProcessorService,
    @Inject(DocumentProcessorService)
    private readonly documentProcessor: DocumentProcessorService,
    @Inject(Stage34RetentionPolicyService)
    private readonly retentionPolicy: Stage34RetentionPolicyService,
    @Optional()
    @Inject(PublicVisibilityPolicy)
    publicVisibilityPolicy?: PublicVisibilityPolicy,
  ) {
    this.publicVisibilityPolicy =
      publicVisibilityPolicy ?? new PublicVisibilityPolicy();
    this.presignedUploadTtlSeconds =
      configService.get<number>('storage.presignedUploadTtlSeconds') ?? 900;
    this.presignedDownloadTtlSeconds =
      configService.get<number>('storage.presignedDownloadTtlSeconds') ?? 120;
    this.schedulerEnabled =
      configService.get<boolean>('mediaDocs.schedulerEnabled') ?? true;
    const processingConcurrency =
      configService.get<number>('mediaDocs.processingConcurrency') ?? 2;
    this.workerSemaphore = new AsyncSemaphore(processingConcurrency);
    this.uploadPromotionLeaseMs =
      configService.get<number>('mediaDocs.uploadPromotionLeaseMs') ?? 60_000;
    this.uploadPromotionMaxAttempts =
      configService.get<number>('mediaDocs.uploadPromotionMaxAttempts') ?? 3;
    this.mediaProcessingTimeoutMs =
      configService.get<number>('mediaDocs.mediaProcessingTimeoutMs') ?? 30_000;
    this.pdfCdrTimeoutMs =
      configService.get<number>('mediaDocs.pdfCdrTimeoutMs') ?? 45_000;
  }

  async onModuleDestroy(): Promise<void> {
    this.shutdownController.abort(new Error('Nest application shutting down'));
    if (this.inFlightWorkers.size > 0) {
      await Promise.allSettled([...this.inFlightWorkers]);
    }
  }

  async createUploadSession(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly dto: CreateUploadSessionDto;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');

    const { dto, mode } = params;
    const normalizedMime = dto.declaredMimeType.trim().toLowerCase();
    const safeBaseName = sanitizeFileName(dto.declaredFileName);
    this.validateDeclaredUploadDto(dto, normalizedMime);

    const access =
      mode === 'INTERNAL'
        ? await this.authorizationService.getBranchScopedAssignments(
            params.actorUserId,
          )
        : undefined;

    const sessionId = randomUUID();
    const stagingBucket = this.storage.getBucketName('STAGING');
    const stagingObjectKey = `staging/${params.propertyId}/${sessionId}/${randomUUID()}-${safeBaseName}`;
    const now = new Date();
    const presignedExpiresAt = new Date(
      now.getTime() + this.presignedUploadTtlSeconds * 1000,
    );
    const capabilityUsableUntil = new Date(
      presignedExpiresAt.getTime() + CLOCK_SKEW_GRACE_MS,
    );

    const createdSession = await this.prisma.$transaction(async (tx) => {
      if (mode === 'OWNER') {
        const actor = await tx.user.findUnique({
          where: { id: params.actorUserId },
          select: {
            id: true,
            userCategory: true,
            status: true,
            deletedAt: true,
          },
        });
        this.accessPolicy.assertActiveCustomerActor(actor);
      }

      const property = await lockPropertyForLifecycle(tx, params.propertyId);

      if (mode === 'OWNER') {
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );
      } else {
        if (property.deletedAt !== null) {
          throw new ConflictException(
            'Soft-deleted property cannot accept uploads.',
          );
        }
        const branch = await tx.branch.findUnique({
          where: { id: property.branchId },
          select: { id: true, isActive: true },
        });
        this.accessPolicy.assertInternalBranchPermission(
          access!,
          'property:create:on_behalf',
          property.branchId,
          branch,
        );
      }

      if (
        property.transactionStatus === TransactionStatus.IN_NEGOTIATION ||
        property.transactionStatus === TransactionStatus.UNDER_OFFER ||
        COMPLETED_DEAL_STATUSES.has(property.transactionStatus)
      ) {
        throw new ConflictException(
          `Uploads are blocked while transaction status is ${property.transactionStatus}.`,
        );
      }

      if (dto.targetKind === UploadTargetKind.PROPERTY_MEDIA) {
        const existingMediaCount = await tx.propertyMedia.count({
          where: { propertyId: property.id, deletedAt: null },
        });
        if (
          existingMediaCount >=
          STAGE34_PROVISIONAL_LIMITS.MAX_MEDIA_PER_PROPERTY
        ) {
          throw new BadRequestException(
            `Property cannot exceed ${STAGE34_PROVISIONAL_LIMITS.MAX_MEDIA_PER_PROPERTY} active media items.`,
          );
        }
      } else {
        const existingDocCount = await tx.propertyDocument.count({
          where: { propertyId: property.id, isArchived: false },
        });
        if (
          existingDocCount >=
          STAGE34_PROVISIONAL_LIMITS.MAX_ACTIVE_DOCUMENTS_PER_PROPERTY
        ) {
          throw new BadRequestException(
            `Property cannot exceed ${STAGE34_PROVISIONAL_LIMITS.MAX_ACTIVE_DOCUMENTS_PER_PROPERTY} active documents.`,
          );
        }
      }

      const session = await tx.uploadSession.create({
        data: {
          id: sessionId,
          propertyId: property.id,
          uploadedByUserId: params.actorUserId,
          targetKind: dto.targetKind,
          declaredMediaType: dto.declaredMediaType ?? null,
          declaredDocumentType: dto.declaredDocumentType ?? null,
          declaredMimeType: normalizedMime,
          declaredFileName: safeBaseName,
          declaredSizeBytes: dto.declaredSizeBytes,
          title:
            dto.targetKind === UploadTargetKind.PROPERTY_DOCUMENT
              ? normalizeRequiredText(dto.title, 'title', 150)
              : null,
          documentNumber: normalizeOptionalText(
            dto.documentNumber,
            'documentNumber',
            100,
          ),
          issuedDate: dto.issuedDate ? new Date(dto.issuedDate) : null,
          issuingOffice: normalizeOptionalText(
            dto.issuingOffice,
            'issuingOffice',
            150,
          ),
          isCover: dto.isCover ?? false,
          sortOrder: dto.sortOrder ?? 0,
          altText: normalizeOptionalText(dto.altText, 'altText', 250),
          stagingBucket,
          stagingObjectKey,
          presignedExpiresAt,
          capabilityUsableUntil,
          status: UploadSessionStatus.PENDING_UPLOAD,
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'UPLOAD_SESSION_CREATED',
          targetType: 'UPLOAD_SESSION',
          targetId: session.id,
          metadata: {
            propertyId: property.id,
            targetKind: dto.targetKind,
            declaredMimeType: normalizedMime,
            declaredSizeBytes: dto.declaredSizeBytes,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return session;
    });

    try {
      if (dto.useMultipart) {
        const partCount = dto.partCount ?? 1;
        const multi = await this.storage.initiateStagingMultipartUpload({
          objectKey: stagingObjectKey,
          contentType: normalizedMime,
          partCount,
          expiresInSeconds: this.presignedUploadTtlSeconds,
        });

        await this.prisma.uploadSession.update({
          where: { id: createdSession.id },
          data: { multipartUploadId: multi.uploadId },
        });

        return {
          uploadSessionId: createdSession.id,
          propertyId: params.propertyId,
          targetKind: createdSession.targetKind,
          status: createdSession.status,
          uploadMode: 'MULTIPART' as const,
          uploadId: multi.uploadId,
          partUrls: multi.partUrls.map((p) => ({
            partNumber: p.partNumber,
            url: p.url,
            expiresAt: p.expiresAt.toISOString(),
          })),
          expiresAt: presignedExpiresAt.toISOString(),
        };
      }

      const presigned = await this.storage.createPresignedStagingPutUrl({
        objectKey: stagingObjectKey,
        contentType: normalizedMime,
        contentLength: dto.declaredSizeBytes,
        expiresInSeconds: this.presignedUploadTtlSeconds,
      });

      return {
        uploadSessionId: createdSession.id,
        propertyId: params.propertyId,
        targetKind: createdSession.targetKind,
        status: createdSession.status,
        uploadMode: 'SINGLE_PUT' as const,
        uploadUrl: presigned.url,
        method: presigned.method,
        requiredHeaders: presigned.requiredHeaders,
        expiresAt: presigned.expiresAt.toISOString(),
      };
    } catch (error) {
      await this.prisma.uploadSession.updateMany({
        where: {
          id: createdSession.id,
          status: UploadSessionStatus.PENDING_UPLOAD,
        },
        data: {
          status: UploadSessionStatus.FAILED,
          failedAt: new Date(),
          lastError: 'Failed to provision staging upload capability.',
        },
      });
      throw error;
    }
  }

  /**
   * Strictly ordered 2-phase completion:
   * - TX1: Lock Property -> Lock UploadSession -> Validate ownership/status/expectedVersion/parts
   *        -> Atomically claim PROCESSING_PROMOTION -> COMMIT. Returns HTTP 202 immediately.
   * - Worker (ONLY AFTER TX1 commits): Multipart complete / HeadObject exact-version inspection ->
   *        ClamAV scan & Sharp/PDF CDR -> Promote to unique destination ->
   * - TX2: Lock Property -> Lock UploadSession -> Verify active leaseToken & PROCESSING_PROMOTION ->
   *        Attach exact promoted Media/Doc & commit AuditLog.
   */
  async completeUploadSession(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly uploadSessionId: string;
    readonly dto: CompleteUploadSessionDto;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.uploadSessionId, 'uploadSessionId');

    const access =
      modeToAccessCheck(params.mode) === 'INTERNAL'
        ? await this.authorizationService.getBranchScopedAssignments(
            params.actorUserId,
          )
        : undefined;

    const now = new Date();

    // TX1: Lock Property -> Lock UploadSession -> Validate -> Atomically claim PROCESSING_PROMOTION -> COMMIT
    const tx1Result = await this.prisma.$transaction(async (tx) => {
      if (params.mode === 'OWNER') {
        const actor = await tx.user.findUnique({
          where: { id: params.actorUserId },
          select: {
            id: true,
            userCategory: true,
            status: true,
            deletedAt: true,
          },
        });
        this.accessPolicy.assertActiveCustomerActor(actor);
      }

      const property = await lockPropertyForLifecycle(tx, params.propertyId);

      if (params.mode === 'OWNER') {
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );
      } else {
        const branch = await tx.branch.findUnique({
          where: { id: property.branchId },
          select: { id: true, isActive: true },
        });
        this.accessPolicy.assertInternalBranchPermission(
          access!,
          'property:create:on_behalf',
          property.branchId,
          branch,
        );
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."upload_sessions"
        WHERE "id" = ${params.uploadSessionId}::uuid
        FOR UPDATE
      `;

      const session = await tx.uploadSession.findUnique({
        where: { id: params.uploadSessionId },
      });

      if (!session || session.propertyId !== params.propertyId) {
        throw new NotFoundException('Upload session not found.');
      }

      if (
        params.mode === 'OWNER' &&
        session.uploadedByUserId !== params.actorUserId
      ) {
        throw new NotFoundException('Upload session not found.');
      }

      if (session.status === UploadSessionStatus.COMPLETED) {
        if (
          params.dto.completionIdempotencyKey &&
          session.completionIdempotencyKey ===
            params.dto.completionIdempotencyKey
        ) {
          const existingMedia = await tx.propertyMedia.findUnique({
            where: { uploadSessionId: session.id },
          });
          const existingDoc = await tx.propertyDocument.findUnique({
            where: { uploadSessionId: session.id },
          });
          return {
            shortCircuit: true as const,
            status: UploadSessionStatus.COMPLETED,
            session,
            propertyVersion: property.version,
            existingMedia,
            existingDoc,
          };
        }
        throw new ConflictException(
          'Upload session has already been completed.',
        );
      }

      if (session.status === UploadSessionStatus.PROCESSING_PROMOTION) {
        if (
          params.dto.completionIdempotencyKey &&
          session.completionIdempotencyKey ===
            params.dto.completionIdempotencyKey
        ) {
          return {
            shortCircuit: true as const,
            status: UploadSessionStatus.PROCESSING_PROMOTION,
            session,
            propertyVersion: property.version,
            existingMedia: null,
            existingDoc: null,
          };
        }
        throw new ConflictException(
          'Upload session completion is already queued or in progress.',
        );
      }

      if (
        session.status === UploadSessionStatus.ABORTED ||
        session.status === UploadSessionStatus.EXPIRED ||
        session.status === UploadSessionStatus.FAILED
      ) {
        throw new ConflictException(
          `Upload session cannot be completed from status ${session.status}.`,
        );
      }

      if (session.presignedExpiresAt <= now) {
        await tx.uploadSession.update({
          where: { id: session.id },
          data: { status: UploadSessionStatus.EXPIRED },
        });
        throw new ConflictException('Upload session has expired.');
      }

      if (
        params.dto.expectedVersion !== undefined &&
        property.version !== params.dto.expectedVersion
      ) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      if (
        session.multipartUploadId &&
        (!params.dto.parts || params.dto.parts.length === 0)
      ) {
        throw new BadRequestException(
          'Completed multipart part list is required for multipart upload completion.',
        );
      }

      const queued = await tx.uploadSession.update({
        where: { id: session.id },
        data: {
          status: UploadSessionStatus.PROCESSING_PROMOTION,
          leaseToken: null,
          leaseExpiresAt: null,
          attemptCount: 0,
          lastError: null,
          ...(params.dto.completionIdempotencyKey
            ? { completionIdempotencyKey: params.dto.completionIdempotencyKey }
            : {}),
        },
      });

      return {
        shortCircuit: false as const,
        status: UploadSessionStatus.PROCESSING_PROMOTION,
        session: queued,
        propertyVersion: property.version,
      };
    });

    if (tx1Result.shortCircuit) {
      return {
        uploadSessionId: tx1Result.session.id,
        status: tx1Result.status,
        idempotentReplay: true,
        propertyVersion: tx1Result.propertyVersion,
        media: tx1Result.existingMedia
          ? toSafeMediaDto(tx1Result.existingMedia)
          : null,
        document: tx1Result.existingDoc
          ? toSafeDocumentDto(tx1Result.existingDoc)
          : null,
      };
    }

    if (params.dto.parts && params.dto.parts.length > 0) {
      this.pendingMultipartParts.set(tx1Result.session.id, params.dto.parts);
    }

    if (this.schedulerEnabled) {
      this.kickBackgroundProcessing();
    }

    return {
      uploadSessionId: tx1Result.session.id,
      status: UploadSessionStatus.PROCESSING_PROMOTION,
      idempotentReplay: false,
      propertyVersion: tx1Result.propertyVersion,
      media: null,
      document: null,
    };
  }

  private kickBackgroundProcessing(): void {
    const task = new Promise<void>((resolve) => {
      setImmediate(() => {
        this.processQueuedUploadSessions(4)
          .then(() => undefined)
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : 'Unknown error';
            this.logger.error(`Background upload worker failed: ${msg}`);
          })
          .finally(resolve);
      });
    });
    this.inFlightWorkers.add(task);
    void task.finally(() => {
      this.inFlightWorkers.delete(task);
    });
  }

  /**
   * Claims and processes durable `PROCESSING_PROMOTION` upload sessions (newly queued or expired leases)
   * with bounded concurrency, strict lease ownership checks, and zero DB locks held during ClamAV/Sharp/PDF CDR.
   */
  async processQueuedUploadSessions(batchSize = 4): Promise<{
    readonly claimedCount: number;
    readonly completedCount: number;
    readonly failedCount: number;
  }> {
    if (this.shutdownController.signal.aborted) {
      return { claimedCount: 0, completedCount: 0, failedCount: 0 };
    }

    const now = new Date();
    const leaseExpiresAt = new Date(
      now.getTime() + this.uploadPromotionLeaseMs,
    );

    const claimOutcome = await this.prisma.$transaction(async (tx) => {
      const candidates = await tx.$queryRaw<
        Array<{ id: string; attempt_count: number }>
      >`
        SELECT "id", "attempt_count"
        FROM "app"."upload_sessions"
        WHERE "status" = 'PROCESSING_PROMOTION'::"app"."UploadSessionStatus"
          AND (
            "lease_token" IS NULL
            OR "lease_expires_at" IS NULL
            OR "lease_expires_at" <= now()
          )
        ORDER BY "created_at" ASC, "id" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT ${Math.max(1, batchSize)}::integer
      `;

      const claimedJobs: Array<{
        sessionId: string;
        leaseToken: string;
        leaseExpiresAt: Date;
      }> = [];
      let expiredMaxAttemptsCount = 0;

      for (const c of candidates) {
        if (c.attempt_count >= this.uploadPromotionMaxAttempts) {
          await tx.uploadSession.update({
            where: { id: c.id },
            data: {
              status: UploadSessionStatus.FAILED,
              failedAt: now,
              leaseToken: null,
              leaseExpiresAt: null,
              lastError:
                'Upload processing lease expired repeatedly after maximum attempts.',
            },
          });
          expiredMaxAttemptsCount += 1;
          continue;
        }

        const leaseToken = randomUUID();
        await tx.uploadSession.update({
          where: { id: c.id },
          data: {
            leaseToken,
            leaseExpiresAt,
            attemptCount: { increment: 1 },
          },
        });
        claimedJobs.push({
          sessionId: c.id,
          leaseToken,
          leaseExpiresAt,
        });
      }

      return { claimedJobs, expiredMaxAttemptsCount };
    });

    if (claimOutcome.claimedJobs.length === 0) {
      return {
        claimedCount: 0,
        completedCount: 0,
        failedCount: claimOutcome.expiredMaxAttemptsCount,
      };
    }

    const outcomes = await Promise.all(
      claimOutcome.claimedJobs.map((job) =>
        this.workerSemaphore.runExclusive(
          () => this.executeClaimedUploadJob(job),
          this.shutdownController.signal,
        ),
      ),
    );

    let completedCount = 0;
    let failedCount = claimOutcome.expiredMaxAttemptsCount;
    for (const o of outcomes) {
      if (o === 'COMPLETED') completedCount += 1;
      else if (o === 'FAILED') failedCount += 1;
    }

    return {
      claimedCount: claimOutcome.claimedJobs.length,
      completedCount,
      failedCount,
    };
  }

  private async executeClaimedUploadJob(job: {
    readonly sessionId: string;
    readonly leaseToken: string;
    readonly leaseExpiresAt: Date;
  }): Promise<'COMPLETED' | 'FAILED' | 'STALE_SKIPPED'> {
    const claimedSession = await this.prisma.uploadSession.findUnique({
      where: { id: job.sessionId },
    });
    if (
      !claimedSession ||
      claimedSession.status !== UploadSessionStatus.PROCESSING_PROMOTION ||
      claimedSession.leaseToken !== job.leaseToken
    ) {
      return 'STALE_SKIPPED';
    }

    const stagingBucket = claimedSession.stagingBucket;
    const stagingKey = claimedSession.stagingObjectKey;
    if (!stagingBucket || !stagingKey) {
      await this.failClaimedSessionIfOwned(
        claimedSession.id,
        job.leaseToken,
        'Staging metadata missing on upload session.',
      );
      return 'FAILED';
    }

    const remainingLeaseMs = job.leaseExpiresAt.getTime() - Date.now();
    if (remainingLeaseMs <= 100) {
      return 'STALE_SKIPPED';
    }

    const baseTimeoutMs =
      claimedSession.targetKind === UploadTargetKind.PROPERTY_MEDIA
        ? this.mediaProcessingTimeoutMs
        : this.pdfCdrTimeoutMs;
    const boundedTimeoutMs = Math.max(
      250,
      Math.min(baseTimeoutMs, remainingLeaseMs),
    );

    const jobController = new AbortController();
    const onShutdown = () =>
      jobController.abort(this.shutdownController.signal.reason);
    this.shutdownController.signal.addEventListener('abort', onShutdown, {
      once: true,
    });
    const leaseTimer = setTimeout(() => {
      jobController.abort(
        new Error(
          `Upload job processing exceeded bounded timeout (${boundedTimeoutMs}ms).`,
        ),
      );
    }, boundedTimeoutMs);

    try {
      throwIfAborted(jobController.signal);

      // Step 6 (ONLY AFTER TX1 committed): Multipart completion + HeadObject exact-version inspection
      let stagingVersionId = claimedSession.stagingVersionId;
      let expectedEtag = claimedSession.expectedEtag;

      if (!stagingVersionId) {
        if (claimedSession.multipartUploadId) {
          let partsToComplete = this.pendingMultipartParts.get(
            claimedSession.id,
          );
          this.pendingMultipartParts.delete(claimedSession.id);

          if (!partsToComplete || partsToComplete.length === 0) {
            const listed = await this.storage.listMultipartUploadParts({
              objectKey: stagingKey,
              uploadId: claimedSession.multipartUploadId,
            });
            if (listed.exists && listed.parts.length > 0) {
              partsToComplete = listed.parts
                .filter((p) => p.etag !== null)
                .map((p) => ({
                  partNumber: p.partNumber,
                  etag: p.etag!,
                }));
            }
          }

          if (partsToComplete && partsToComplete.length > 0) {
            try {
              const multiDone =
                await this.storage.completeStagingMultipartUpload({
                  objectKey: stagingKey,
                  uploadId: claimedSession.multipartUploadId,
                  parts: partsToComplete,
                });
              stagingVersionId = multiDone.versionId;
              expectedEtag = multiDone.etag;
            } catch (mpErr) {
              const msg = mpErr instanceof Error ? mpErr.message : '';
              if (!/NoSuchUpload/i.test(msg)) {
                throw mpErr;
              }
              // Prior worker already completed multipart before persisting stagingVersionId; inspect via HeadObject below
            }
          }
        }

        const head = await this.storage.headObject({
          bucket: stagingBucket,
          objectKey: stagingKey,
          versionId: stagingVersionId ?? undefined,
          credentialScope: 'PROCESSOR',
        });
        if (!head) {
          throw new BadRequestException(
            'Uploaded object was not found in quarantine staging.',
          );
        }
        if (
          head.contentLength <= 0 ||
          head.contentLength > claimedSession.declaredSizeBytes + 4096 ||
          head.contentLength > STAGE34_PROVISIONAL_LIMITS.MAX_PDF_BYTES
        ) {
          throw new BadRequestException(
            `Uploaded object size (${head.contentLength} bytes) failed declared size verification.`,
          );
        }

        stagingVersionId = head.versionId;
        expectedEtag = expectedEtag ?? head.etag;

        const pinnedRes = await this.prisma.uploadSession.updateMany({
          where: {
            id: claimedSession.id,
            status: UploadSessionStatus.PROCESSING_PROMOTION,
            leaseToken: job.leaseToken,
            leaseExpiresAt: { gt: new Date() },
          },
          data: {
            stagingVersionId,
            expectedEtag,
          },
        });
        if (pinnedRes.count === 0) {
          return 'STALE_SKIPPED';
        }
      }

      throwIfAborted(jobController.signal);
      const rawBytes = await this.storage.readExactObjectVersionBytes({
        bucket: stagingBucket,
        objectKey: stagingKey,
        versionId: stagingVersionId,
        maxBytes: STAGE34_PROVISIONAL_LIMITS.MAX_PDF_BYTES,
      });
      throwIfAborted(jobController.signal);

      if (claimedSession.targetKind === UploadTargetKind.PROPERTY_MEDIA) {
        const mediaType =
          claimedSession.declaredMediaType ?? PropertyMediaType.IMAGE;
        const processed = await this.mediaProcessor.processImageBuffer({
          rawBytes,
          mediaType,
          timeoutMs: boundedTimeoutMs,
          signal: jobController.signal,
        });

        throwIfAborted(jobController.signal);
        const mediaId = randomUUID();
        const sanitizedBucket = this.storage.getBucketName('MEDIA_VAULT');
        const sanitizedObjectKey = `media/${claimedSession.propertyId}/${mediaId}/${randomUUID()}.${processed.outputExtension}`;

        const putRes = await this.storage.putServerObject({
          bucket: sanitizedBucket,
          objectKey: sanitizedObjectKey,
          body: processed.sanitizedBuffer,
          contentType: processed.outputMimeType,
          ifNoneMatch: true,
        });

        await this.finalizeMediaAttachmentInTx2({
          actorUserId: claimedSession.uploadedByUserId,
          propertyId: claimedSession.propertyId,
          sessionId: claimedSession.id,
          leaseToken: job.leaseToken,
          mediaId,
          mediaType,
          stagingVersionId,
          expectedEtag,
          originalSha256Hex: processed.originalSha256Hex,
          sanitizedBucket,
          sanitizedObjectKey,
          sanitizedVersionId: putRes.versionId,
          sanitizedSha256Hex: processed.sanitizedSha256Hex,
          outputMimeType: processed.outputMimeType,
          sanitizedSizeBytes: processed.sanitizedBuffer.byteLength,
          widthPx: processed.widthPx,
          heightPx: processed.heightPx,
          provenance: processed.provenance,
        });

        return 'COMPLETED';
      }

      // PROPERTY_DOCUMENT: strict separation of original raw evidence and CDR sanitized derivative
      const docResult = await this.documentProcessor.processDocumentBuffer({
        rawBytes,
        timeoutMs: boundedTimeoutMs,
        signal: jobController.signal,
      });
      throwIfAborted(jobController.signal);

      const documentId = randomUUID();
      const docsBucket = this.storage.getBucketName('DOCS_EVIDENCE');
      const origExt =
        docResult.originalDetectedMimeType === 'application/pdf'
          ? 'pdf'
          : extensionFromMime(docResult.originalDetectedMimeType);
      const sanExt =
        docResult.sanitizedMimeType === 'application/pdf'
          ? 'pdf'
          : extensionFromMime(docResult.sanitizedMimeType);

      const originalDestKey = `docs/${claimedSession.propertyId}/${documentId}/original-${randomUUID()}.${origExt}`;
      const sanitizedDestKey = `docs/${claimedSession.propertyId}/${documentId}/sanitized-${randomUUID()}.${sanExt}`;

      const copyRes = await this.storage.copyExactVersionToDestination({
        sourceBucket: stagingBucket,
        sourceKey: stagingKey,
        sourceVersionId: stagingVersionId,
        sourceEtag: claimedSession.expectedEtag,
        destinationBucket: docsBucket,
        destinationKey: originalDestKey,
        contentType: docResult.originalDetectedMimeType,
      });

      const putSanitizedRes = await this.storage.putServerObject({
        bucket: docsBucket,
        objectKey: sanitizedDestKey,
        body: docResult.sanitizedBuffer,
        contentType: docResult.sanitizedMimeType,
        ifNoneMatch: true,
      });

      await this.finalizeDocumentAttachmentInTx2({
        actorUserId: claimedSession.uploadedByUserId,
        propertyId: claimedSession.propertyId,
        sessionId: claimedSession.id,
        leaseToken: job.leaseToken,
        documentId,
        stagingVersionId,
        expectedEtag,
        originalSha256Hex: docResult.originalSha256Hex,
        originalMimeType: docResult.originalDetectedMimeType,
        originalSizeBytes: rawBytes.byteLength,
        storageBucket: docsBucket,
        objectKey: originalDestKey,
        storageVersionId: copyRes.destinationVersionId,
        derivedSanitizedBucket: docsBucket,
        derivedSanitizedObjectKey: sanitizedDestKey,
        derivedSanitizedVersionId: putSanitizedRes.versionId,
        derivedSanitizedSha256Hex: docResult.sanitizedSha256Hex,
        derivedSanitizedMimeType: docResult.sanitizedMimeType,
        derivedSanitizedSizeBytes: docResult.sanitizedBuffer.byteLength,
        pageCount: docResult.pageCount,
        cdrProvenance: docResult.provenance,
      });

      return 'COMPLETED';
    } catch (error) {
      if (
        error instanceof ConflictException &&
        error.message.includes('lease expired')
      ) {
        return 'STALE_SKIPPED';
      }
      const safeErr =
        error instanceof Error ? error.message.slice(0, 480) : 'Upload failed';
      await this.failClaimedSessionIfOwned(
        claimedSession.id,
        job.leaseToken,
        safeErr,
      );
      return 'FAILED';
    } finally {
      clearTimeout(leaseTimer);
      this.shutdownController.signal.removeEventListener('abort', onShutdown);
    }
  }

  private async failClaimedSessionIfOwned(
    sessionId: string,
    leaseToken: string,
    reason: string,
  ): Promise<void> {
    await this.prisma.uploadSession.updateMany({
      where: {
        id: sessionId,
        status: UploadSessionStatus.PROCESSING_PROMOTION,
        leaseToken,
        leaseExpiresAt: { gt: new Date() },
      },
      data: {
        status: UploadSessionStatus.FAILED,
        failedAt: new Date(),
        leaseToken: null,
        leaseExpiresAt: null,
        lastError: reason.slice(0, 480),
      },
    });
  }

  private async finalizeMediaAttachmentInTx2(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly sessionId: string;
    readonly leaseToken: string;
    readonly mediaId: string;
    readonly mediaType: PropertyMediaType;
    readonly stagingVersionId: string;
    readonly expectedEtag: string | null;
    readonly originalSha256Hex: string;
    readonly sanitizedBucket: string;
    readonly sanitizedObjectKey: string;
    readonly sanitizedVersionId: string;
    readonly sanitizedSha256Hex: string;
    readonly outputMimeType: string;
    readonly sanitizedSizeBytes: number;
    readonly widthPx: number;
    readonly heightPx: number;
    readonly provenance: Prisma.InputJsonValue;
    readonly expectedPropertyVersion?: number;
    readonly requestMeta?: RequestMeta;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);
      if (
        params.expectedPropertyVersion !== undefined &&
        property.version !== params.expectedPropertyVersion
      ) {
        throw new ConflictException(
          `Property version conflict: expected ${params.expectedPropertyVersion}, found ${property.version}.`,
        );
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."upload_sessions"
        WHERE "id" = ${params.sessionId}::uuid
        FOR UPDATE
      `;
      const session = await tx.uploadSession.findUnique({
        where: { id: params.sessionId },
      });
      const now = new Date();
      if (
        !session ||
        session.status !== UploadSessionStatus.PROCESSING_PROMOTION ||
        session.leaseToken !== params.leaseToken ||
        !session.leaseExpiresAt ||
        session.leaseExpiresAt <= now
      ) {
        throw new ConflictException(
          'Upload session lease expired or was already finalized.',
        );
      }

      if (session.isCover) {
        await tx.$queryRaw`
          SELECT "id" FROM "app"."property_media"
          WHERE "property_id" = ${property.id}::uuid
          ORDER BY "id" ASC
          FOR UPDATE
        `;
        await tx.propertyMedia.updateMany({
          where: { propertyId: property.id, isCover: true, deletedAt: null },
          data: { isCover: false },
        });
      }
      const media = await tx.propertyMedia.create({
        data: {
          id: params.mediaId,
          propertyId: property.id,
          uploadedByUserId: session.uploadedByUserId,
          uploadSessionId: session.id,
          mediaType: params.mediaType,
          stagingBucket: session.stagingBucket,
          stagingObjectKey: session.stagingObjectKey,
          stagingVersionId: params.stagingVersionId,
          sanitizedBucket: params.sanitizedBucket,
          sanitizedObjectKey: params.sanitizedObjectKey,
          sanitizedVersionId: params.sanitizedVersionId,
          sanitizedSha256Hex: params.sanitizedSha256Hex,
          mimeType: params.outputMimeType,
          fileSizeBytes: params.sanitizedSizeBytes,
          widthPx: params.widthPx,
          heightPx: params.heightPx,
          sha256Hex: params.originalSha256Hex,
          scanStatus: FileScanStatus.CLEAN,
          scannedAt: now,
          processingStatus: MediaProcessingStatus.PROCESSED,
          processingProvenance: params.provenance,
          exifStripped: true,
          isCover: session.isCover,
          sortOrder: session.sortOrder,
          altText: session.altText,
        },
      });

      await tx.$executeRaw`
        SELECT "app"."stage34_seal_object_key"(
          ${params.sanitizedBucket},
          ${params.sanitizedObjectKey},
          true,
          NULL::timestamptz
        )
      `;

      await tx.uploadSession.update({
        where: { id: session.id },
        data: {
          status: UploadSessionStatus.COMPLETED,
          stagingVersionId: params.stagingVersionId,
          expectedEtag: params.expectedEtag,
          observedSha256Hex: params.originalSha256Hex,
          leaseToken: null,
          leaseExpiresAt: null,
          completedAt: now,
        },
      });

      const editEffect = this.lifecyclePolicy.evaluateMaterialEditEffect({
        property,
        isMaterialEdit: true,
      });

      const updatedProp = await tx.property.update({
        where: { id: property.id },
        data: {
          ...buildPropertyTransitionResetData(editEffect),
          version: { increment: 1 },
        },
        select: { version: true },
      });

      await finalizeMaterialEditTransitionSideEffects({
        tx,
        effect: editEffect,
        propertyId: property.id,
        actorUserId: params.actorUserId,
        fromPublicationStatus: property.publicationStatus,
        fromTransactionStatus: property.transactionStatus,
        expiryCycleSeq: property.expiryCycleSeq,
        detail: 'New media item attached to property listing',
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'PROPERTY_MEDIA_UPLOAD_COMPLETED',
          targetType: 'PROPERTY_MEDIA',
          targetId: media.id,
          metadata: {
            propertyId: property.id,
            uploadSessionId: session.id,
            mediaType: media.mediaType,
            exifStripped: true,
            widthPx: params.widthPx,
            heightPx: params.heightPx,
            reapprovalTriggered: editEffect === 'REAPPROVE_TO_DRAFT',
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return { media, propertyVersion: updatedProp.version };
    });
  }

  private async finalizeDocumentAttachmentInTx2(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly sessionId: string;
    readonly leaseToken: string;
    readonly documentId: string;
    readonly stagingVersionId: string;
    readonly expectedEtag: string | null;
    readonly originalSha256Hex: string;
    readonly originalMimeType: string;
    readonly originalSizeBytes: number;
    readonly storageBucket: string;
    readonly objectKey: string;
    readonly storageVersionId: string;
    readonly derivedSanitizedBucket: string;
    readonly derivedSanitizedObjectKey: string;
    readonly derivedSanitizedVersionId: string;
    readonly derivedSanitizedSha256Hex: string;
    readonly derivedSanitizedMimeType: string;
    readonly derivedSanitizedSizeBytes: number;
    readonly pageCount: number;
    readonly cdrProvenance: Prisma.InputJsonValue;
    readonly expectedPropertyVersion?: number;
    readonly requestMeta?: RequestMeta;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);
      if (
        params.expectedPropertyVersion !== undefined &&
        property.version !== params.expectedPropertyVersion
      ) {
        throw new ConflictException(
          `Property version conflict: expected ${params.expectedPropertyVersion}, found ${property.version}.`,
        );
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."upload_sessions"
        WHERE "id" = ${params.sessionId}::uuid
        FOR UPDATE
      `;
      const session = await tx.uploadSession.findUnique({
        where: { id: params.sessionId },
      });
      const now = new Date();
      if (
        !session ||
        session.status !== UploadSessionStatus.PROCESSING_PROMOTION ||
        session.leaseToken !== params.leaseToken ||
        !session.leaseExpiresAt ||
        session.leaseExpiresAt <= now
      ) {
        throw new ConflictException(
          'Upload session lease expired or was already finalized.',
        );
      }
      const doc = await tx.propertyDocument.create({
        data: {
          id: params.documentId,
          propertyId: property.id,
          uploadedByUserId: session.uploadedByUserId,
          uploadSessionId: session.id,
          documentType:
            session.declaredDocumentType ?? PropertyDocumentType.OTHER,
          title: session.title ?? 'Uploaded Property Document',
          documentNumber: session.documentNumber,
          issuedDate: session.issuedDate,
          issuingOffice: session.issuingOffice,
          storageBucket: params.storageBucket,
          objectKey: params.objectKey,
          storageVersionId: params.storageVersionId,
          derivedSanitizedBucket: params.derivedSanitizedBucket,
          derivedSanitizedObjectKey: params.derivedSanitizedObjectKey,
          derivedSanitizedVersionId: params.derivedSanitizedVersionId,
          derivedSanitizedSha256Hex: params.derivedSanitizedSha256Hex,
          derivedSanitizedMimeType: params.derivedSanitizedMimeType,
          derivedSanitizedSizeBytes: params.derivedSanitizedSizeBytes,
          mimeType: params.originalMimeType,
          fileSizeBytes: params.originalSizeBytes,
          pageCount: params.pageCount,
          sha256Hex: params.originalSha256Hex,
          scanStatus: FileScanStatus.CLEAN,
          scannedAt: now,
          cdrApplied: true,
          cdrProvenance: params.cdrProvenance,
        },
      });

      await tx.$executeRaw`
        SELECT "app"."stage34_seal_object_key"(
          ${params.storageBucket},
          ${params.objectKey},
          true,
          NULL::timestamptz
        )
      `;
      await tx.$executeRaw`
        SELECT "app"."stage34_seal_object_key"(
          ${params.derivedSanitizedBucket},
          ${params.derivedSanitizedObjectKey},
          true,
          NULL::timestamptz
        )
      `;

      // Retire staging pointer on UploadSession once original evidence + sanitized derivative exist
      await tx.uploadSession.update({
        where: { id: session.id },
        data: {
          status: UploadSessionStatus.COMPLETED,
          stagingVersionId: params.stagingVersionId,
          expectedEtag: params.expectedEtag,
          observedSha256Hex: params.originalSha256Hex,
          leaseToken: null,
          leaseExpiresAt: null,
          completedAt: now,
        },
      });

      const editEffect = this.lifecyclePolicy.evaluateMaterialEditEffect({
        property,
        isMaterialEdit: true,
      });

      const updatedProp = await tx.property.update({
        where: { id: property.id },
        data: {
          ...buildPropertyTransitionResetData(editEffect),
          version: { increment: 1 },
        },
        select: { version: true },
      });

      await finalizeMaterialEditTransitionSideEffects({
        tx,
        effect: editEffect,
        propertyId: property.id,
        actorUserId: params.actorUserId,
        fromPublicationStatus: property.publicationStatus,
        fromTransactionStatus: property.transactionStatus,
        expiryCycleSeq: property.expiryCycleSeq,
        detail: 'New property document attached to listing',
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'PROPERTY_DOCUMENT_UPLOAD_COMPLETED',
          targetType: 'PROPERTY_DOCUMENT',
          targetId: doc.id,
          metadata: {
            propertyId: property.id,
            uploadSessionId: session.id,
            documentType: doc.documentType,
            pageCount: params.pageCount,
            cdrApplied: true,
            reapprovalTriggered: editEffect === 'REAPPROVE_TO_DRAFT',
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return { document: doc, propertyVersion: updatedProp.version };
    });
  }

  async abortUploadSession(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly uploadSessionId: string;
    readonly dto: AbortUploadSessionDto;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.uploadSessionId, 'uploadSessionId');

    const access =
      params.mode === 'INTERNAL'
        ? await this.authorizationService.getBranchScopedAssignments(
            params.actorUserId,
          )
        : undefined;

    const session = await this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);
      if (params.mode === 'OWNER') {
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );
      } else {
        const branch = await tx.branch.findUnique({
          where: { id: property.branchId },
          select: { id: true, isActive: true },
        });
        this.accessPolicy.assertInternalBranchPermission(
          access!,
          'property:create:on_behalf',
          property.branchId,
          branch,
        );
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."upload_sessions"
        WHERE "id" = ${params.uploadSessionId}::uuid
        FOR UPDATE
      `;
      const row = await tx.uploadSession.findUnique({
        where: { id: params.uploadSessionId },
      });
      if (!row || row.propertyId !== params.propertyId) {
        throw new NotFoundException('Upload session not found.');
      }
      if (row.status === UploadSessionStatus.COMPLETED) {
        throw new ConflictException(
          'Completed upload session cannot be aborted.',
        );
      }
      if (row.status === UploadSessionStatus.PROCESSING_PROMOTION) {
        throw new ConflictException('Upload session is currently promoting.');
      }
      if (row.status === UploadSessionStatus.ABORTED) {
        return row;
      }

      const updated = await tx.uploadSession.update({
        where: { id: row.id },
        data: {
          status: UploadSessionStatus.ABORTED,
          abortedAt: new Date(),
          lastError: normalizeOptionalText(params.dto.reason, 'reason', 300),
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'UPLOAD_SESSION_ABORTED',
          targetType: 'UPLOAD_SESSION',
          targetId: row.id,
          metadata: { propertyId: property.id },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated;
    });

    // External multipart abort outside DB locks + ListParts verification (single PUT URLs wait for capabilityUsableUntil)
    this.pendingMultipartParts.delete(session.id);
    if (session.multipartUploadId && session.stagingObjectKey) {
      await this.storage.abortStagingMultipartUpload({
        objectKey: session.stagingObjectKey,
        uploadId: session.multipartUploadId,
      });
      const mpCheck = await this.storage.listMultipartUploadParts({
        objectKey: session.stagingObjectKey,
        uploadId: session.multipartUploadId,
      });
      if (mpCheck.exists) {
        await this.storage.abortStagingMultipartUpload({
          objectKey: session.stagingObjectKey,
          uploadId: session.multipartUploadId,
        });
      }
    }

    return {
      uploadSessionId: session.id,
      status: session.status,
      abortedAt: session.abortedAt?.toISOString() ?? null,
    };
  }

  async getUploadSessionStatus(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly uploadSessionId: string;
    readonly mode: 'OWNER' | 'INTERNAL';
  }) {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.uploadSessionId, 'uploadSessionId');

    const branchAssignments =
      params.mode === 'INTERNAL'
        ? await this.authorizationService.getBranchScopedAssignments(
            params.actorUserId,
          )
        : undefined;

    return this.prisma.$transaction(async (tx) => {
      // Read session BEFORE property.version so under PostgreSQL READ COMMITTED a concurrent TX2
      // commit cannot pair COMPLETED session with a pre-commit stale property.version!
      const session = await tx.uploadSession.findUnique({
        where: { id: params.uploadSessionId },
      });

      const property = await tx.property.findUnique({
        where: { id: params.propertyId },
        select: {
          id: true,
          ownerUserId: true,
          branchId: true,
          publicationStatus: true,
          transactionStatus: true,
          version: true,
          deletedAt: true,
        },
      });

      if (params.mode === 'OWNER') {
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );
      } else {
        if (!property) {
          throw new NotFoundException('Property not found.');
        }
        const branch = await tx.branch.findUnique({
          where: { id: property.branchId },
          select: { id: true, isActive: true },
        });
        this.accessPolicy.assertInternalBranchPermission(
          branchAssignments!,
          'property:read:internal',
          property.branchId,
          branch,
        );
      }

      if (!session || session.propertyId !== params.propertyId) {
        throw new NotFoundException('Upload session not found.');
      }

      const media =
        session.status === UploadSessionStatus.COMPLETED &&
        session.targetKind === UploadTargetKind.PROPERTY_MEDIA
          ? await tx.propertyMedia.findUnique({
              where: { uploadSessionId: session.id },
            })
          : null;
      const document =
        session.status === UploadSessionStatus.COMPLETED &&
        session.targetKind === UploadTargetKind.PROPERTY_DOCUMENT
          ? await tx.propertyDocument.findUnique({
              where: { uploadSessionId: session.id },
            })
          : null;

      return {
        uploadSessionId: session.id,
        propertyId: session.propertyId,
        targetKind: session.targetKind,
        status: session.status,
        propertyVersion: property.version,
        declaredMimeType: session.declaredMimeType,
        declaredSizeBytes: session.declaredSizeBytes,
        presignedExpiresAt: session.presignedExpiresAt.toISOString(),
        attemptCount: session.attemptCount,
        leaseExpiresAt: session.leaseExpiresAt?.toISOString() ?? null,
        completedAt: session.completedAt?.toISOString() ?? null,
        abortedAt: session.abortedAt?.toISOString() ?? null,
        failedAt: session.failedAt?.toISOString() ?? null,
        lastError: session.lastError,
        media: media ? toSafeMediaDto(media) : null,
        document: document ? toSafeDocumentDto(document) : null,
      };
    });
  }

  async listPropertyMedia(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly mode: 'OWNER' | 'INTERNAL';
  }) {
    await this.assertCanReadPropertyAssets(params);
    const items = await this.prisma.propertyMedia.findMany({
      where: { propertyId: params.propertyId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return { items: items.map(toSafeMediaDto) };
  }

  async listPropertyDocuments(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly mode: 'OWNER' | 'INTERNAL';
  }) {
    const ctx = await this.assertCanReadPropertyAssets(params);
    const where: Prisma.PropertyDocumentWhereInput = {
      propertyId: params.propertyId,
      isArchived: false,
      ...(params.mode === 'OWNER'
        ? { documentType: { not: PropertyDocumentType.CITIZENSHIP_ID } }
        : ctx.isBrokerOnlyInBranch
          ? { documentType: { not: PropertyDocumentType.CITIZENSHIP_ID } }
          : {}),
    };
    const items = await this.prisma.propertyDocument.findMany({
      where,
      orderBy: { createdAt: 'asc' },
    });
    return { items: items.map(toSafeDocumentDto) };
  }

  async updateMediaMetadata(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly mediaId: string;
    readonly dto: UpdateMediaMetadataDto;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.mediaId, 'mediaId');
    const access =
      params.mode === 'INTERNAL'
        ? await this.authorizationService.getBranchScopedAssignments(
            params.actorUserId,
          )
        : undefined;

    return this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);
      if (params.mode === 'OWNER') {
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );
      } else {
        const branch = await tx.branch.findUnique({
          where: { id: property.branchId },
          select: { id: true, isActive: true },
        });
        this.accessPolicy.assertInternalBranchPermission(
          access!,
          'property:create:on_behalf',
          property.branchId,
          branch,
        );
      }

      if (property.version !== params.dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."property_media"
        WHERE "property_id" = ${property.id}::uuid
        ORDER BY "id" ASC
        FOR UPDATE
      `;
      const media = await tx.propertyMedia.findUnique({
        where: { id: params.mediaId },
      });
      if (
        !media ||
        media.propertyId !== property.id ||
        media.deletedAt !== null
      ) {
        throw new NotFoundException('Property media not found.');
      }

      const coverChanged =
        params.dto.isCover !== undefined &&
        params.dto.isCover !== media.isCover;
      if (coverChanged && params.dto.isCover) {
        await tx.propertyMedia.updateMany({
          where: { propertyId: property.id, isCover: true, deletedAt: null },
          data: { isCover: false },
        });
      }

      const updatedMedia = await tx.propertyMedia.update({
        where: { id: media.id },
        data: {
          ...(params.dto.isCover !== undefined
            ? { isCover: params.dto.isCover }
            : {}),
          ...(params.dto.sortOrder !== undefined
            ? { sortOrder: params.dto.sortOrder }
            : {}),
          ...(params.dto.altText !== undefined
            ? {
                altText: normalizeOptionalText(
                  params.dto.altText,
                  'altText',
                  250,
                ),
              }
            : {}),
        },
      });

      const isMaterialEdit = coverChanged;
      const editEffect = this.lifecyclePolicy.evaluateMaterialEditEffect({
        property,
        isMaterialEdit,
      });

      const updatedProp = await tx.property.update({
        where: { id: property.id },
        data: {
          ...buildPropertyTransitionResetData(editEffect),
          version: { increment: 1 },
        },
        select: { version: true },
      });

      await finalizeMaterialEditTransitionSideEffects({
        tx,
        effect: editEffect,
        propertyId: property.id,
        actorUserId: params.actorUserId,
        fromPublicationStatus: property.publicationStatus,
        fromTransactionStatus: property.transactionStatus,
        expiryCycleSeq: property.expiryCycleSeq,
        detail: 'Cover media updated on property listing',
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'PROPERTY_MEDIA_METADATA_UPDATED',
          targetType: 'PROPERTY_MEDIA',
          targetId: media.id,
          metadata: {
            propertyId: property.id,
            coverChanged,
            reapprovalTriggered: editEffect === 'REAPPROVE_TO_DRAFT',
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return {
        propertyVersion: updatedProp.version,
        media: toSafeMediaDto(updatedMedia),
      };
    });
  }

  async moderateMedia(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly mediaId: string;
    readonly dto: ModerateMediaDto;
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.mediaId, 'mediaId');
    if (params.dto.decision === MediaModerationStatus.PENDING) {
      throw new BadRequestException(
        'Moderation decision must be APPROVED or REJECTED.',
      );
    }

    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );

    return this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);
      const branch = await tx.branch.findUnique({
        where: { id: property.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:media:moderate',
        property.branchId,
        branch,
      );

      if (property.version !== params.dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."property_media"
        WHERE "id" = ${params.mediaId}::uuid
        FOR UPDATE
      `;
      const media = await tx.propertyMedia.findUnique({
        where: { id: params.mediaId },
      });
      if (
        !media ||
        media.propertyId !== property.id ||
        media.deletedAt !== null
      ) {
        throw new NotFoundException('Property media not found.');
      }

      if (params.dto.decision === MediaModerationStatus.APPROVED) {
        if (
          media.processingStatus !== MediaProcessingStatus.PROCESSED ||
          !media.exifStripped ||
          media.scanStatus !== FileScanStatus.CLEAN ||
          !media.sanitizedBucket ||
          !media.sanitizedObjectKey
        ) {
          throw new ConflictException(
            'Media cannot be approved before clean scan, EXIF removal, and sanitized promotion.',
          );
        }
      }

      const now = new Date();
      const updatedMedia = await tx.propertyMedia.update({
        where: { id: media.id },
        data: {
          moderationStatus: params.dto.decision,
          moderatedByUserId: params.actorUserId,
          moderatedAt: now,
          moderationNote: normalizeOptionalText(params.dto.note, 'note', 500),
          ...(params.dto.decision === MediaModerationStatus.APPROVED
            ? {
                cleanBucket: media.sanitizedBucket,
                cleanObjectKey: media.sanitizedObjectKey,
                cleanVersionId: media.sanitizedVersionId,
              }
            : {
                cleanBucket: null,
                cleanObjectKey: null,
                cleanVersionId: null,
              }),
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: `PROPERTY_MEDIA_${params.dto.decision}`,
          targetType: 'PROPERTY_MEDIA',
          targetId: media.id,
          metadata: { propertyId: property.id },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return toSafeMediaDto(updatedMedia);
    });
  }

  async verifyDocument(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly documentId: string;
    readonly dto: VerifyDocumentDto;
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.documentId, 'documentId');
    if (params.dto.decision === DocumentVerificationStatus.PENDING) {
      throw new BadRequestException('Verification decision cannot be PENDING.');
    }

    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );

    return this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);
      const branch = await tx.branch.findUnique({
        where: { id: property.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:document:verify',
        property.branchId,
        branch,
      );

      if (property.version !== params.dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."property_documents"
        WHERE "id" = ${params.documentId}::uuid
        FOR UPDATE
      `;
      const doc = await tx.propertyDocument.findUnique({
        where: { id: params.documentId },
      });
      if (!doc || doc.propertyId !== property.id || doc.isArchived) {
        throw new NotFoundException('Property document not found.');
      }

      if (
        params.dto.decision === DocumentVerificationStatus.VERIFIED &&
        (!doc.cdrApplied || doc.scanStatus !== FileScanStatus.CLEAN)
      ) {
        throw new ConflictException(
          'Document cannot be verified before malware scan and CDR sanitization.',
        );
      }

      const now = new Date();
      const updated = await tx.propertyDocument.update({
        where: { id: doc.id },
        data: {
          verificationStatus: params.dto.decision,
          verifiedByUserId: params.actorUserId,
          verifiedAt: now,
          verificationNote: normalizeOptionalText(params.dto.note, 'note', 500),
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: `PROPERTY_DOCUMENT_${params.dto.decision}`,
          targetType: 'PROPERTY_DOCUMENT',
          targetId: doc.id,
          metadata: {
            propertyId: property.id,
            documentType: doc.documentType,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return toSafeDocumentDto(updated);
    });
  }

  async archiveDocument(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly documentId: string;
    readonly dto: ArchiveOrDeleteAssetDto;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.documentId, 'documentId');
    const access =
      params.mode === 'INTERNAL'
        ? await this.authorizationService.getBranchScopedAssignments(
            params.actorUserId,
          )
        : undefined;

    return this.prisma.$transaction(async (tx) => {
      // Rank 1A
      const property = await lockPropertyForLifecycle(tx, params.propertyId);
      if (params.mode === 'OWNER') {
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );
      } else {
        const branch = await tx.branch.findUnique({
          where: { id: property.branchId },
          select: { id: true, isActive: true },
        });
        this.accessPolicy.assertInternalBranchPermission(
          access!,
          'property:create:on_behalf',
          property.branchId,
          branch,
        );
      }

      if (property.version !== params.dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      // Rank 2: Check effective holds before Rank 5 mutation
      await tx.$queryRaw`
        SELECT "id" FROM "app"."legal_holds"
        WHERE "property_id" = ${property.id}::uuid
        ORDER BY "id" ASC
        FOR SHARE
      `;

      // Rank 5
      await tx.$queryRaw`
        SELECT "id" FROM "app"."property_documents"
        WHERE "id" = ${params.documentId}::uuid
        FOR UPDATE
      `;
      const doc = await tx.propertyDocument.findUnique({
        where: { id: params.documentId },
      });
      if (!doc || doc.propertyId !== property.id || doc.isArchived) {
        throw new NotFoundException('Property document not found.');
      }

      const reason = normalizeRequiredText(params.dto.reason, 'reason', 500);
      const now = new Date();

      const keyPairs = collectDocKeyPairs(doc);
      const hasEffectiveHold = await hasAnyEffectiveCoverageForKeys(
        tx,
        keyPairs,
      );
      const isCompletedDeal = COMPLETED_DEAL_STATUSES.has(
        property.transactionStatus,
      );

      let purged = false;
      if (params.dto.requestPurge) {
        if (property.legalHold || hasEffectiveHold) {
          throw new ConflictException(
            'Document cannot be purged while an active or pending legal hold applies.',
          );
        }
        if (
          !this.retentionPolicy.canAutomaticallyPurgeTransactionEvidence({
            isCompletedTransaction: isCompletedDeal,
            hasEffectiveLegalHold: false,
          })
        ) {
          throw new ConflictException(
            'Completed transaction evidence cannot be auto-purged while legal retention holds automatic destruction disabled.',
          );
        }
        purged = true;
      }

      // If purging, clear UploadSession staging pointers first if needed and clear doc object slots so ref_count -> 0
      const updatedDoc = await tx.propertyDocument.update({
        where: { id: doc.id },
        data: {
          isArchived: true,
          archivedAt: now,
          archivedByUserId: params.actorUserId,
          ...(purged
            ? {
                storageBucket: null,
                objectKey: null,
                storageVersionId: null,
                derivedSanitizedBucket: null,
                derivedSanitizedObjectKey: null,
                derivedSanitizedVersionId: null,
                purgedAt: now,
              }
            : {}),
        },
      });

      if (purged) {
        for (const pair of keyPairs.sort((a, b) =>
          `${a.bucket}:${a.objectKey}`.localeCompare(
            `${b.bucket}:${b.objectKey}`,
          ),
        )) {
          const rows = await tx.$queryRaw<
            Array<{ active_ref_count: number; status: string }>
          >`
            SELECT "active_ref_count", "status"
            FROM "app"."stage34_lock_object_key"(${pair.bucket}, ${pair.objectKey})
          `;
          if (
            rows[0] &&
            rows[0].active_ref_count === 0 &&
            rows[0].status === 'ACTIVE'
          ) {
            const keyIdRows = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT "app"."stage34_prepare_key_for_deletion"(
                ${pair.bucket},
                ${pair.objectKey}
              ) AS "id"
            `;
            const keyId = keyIdRows[0].id;
            // Rank 7B (Class B leaf enqueue)
            await tx.$executeRaw`
              INSERT INTO "app"."object_deletion_jobs" (
                "object_key_id", "bucket", "object_key", "reason", "status", "updated_at"
              ) VALUES (
                ${keyId}::uuid,
                ${pair.bucket},
                ${pair.objectKey},
                'DOCUMENT_PURGE'::"app"."ObjectDeletionReason",
                'PENDING'::"app"."ObjectDeletionJobStatus",
                now()
              )
              ON CONFLICT DO NOTHING
            `;
          }
        }
      }

      const editEffect = this.lifecyclePolicy.evaluateMaterialEditEffect({
        property,
        isMaterialEdit: true,
      });

      const updatedProp = await tx.property.update({
        where: { id: property.id },
        data: {
          ...buildPropertyTransitionResetData(editEffect),
          version: { increment: 1 },
        },
        select: { version: true },
      });

      await finalizeMaterialEditTransitionSideEffects({
        tx,
        effect: editEffect,
        propertyId: property.id,
        actorUserId: params.actorUserId,
        fromPublicationStatus: property.publicationStatus,
        fromTransactionStatus: property.transactionStatus,
        expiryCycleSeq: property.expiryCycleSeq,
        detail: `Document archived: ${reason}`,
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: purged
            ? 'PROPERTY_DOCUMENT_ARCHIVED_AND_PURGE_QUEUED'
            : 'PROPERTY_DOCUMENT_ARCHIVED',
          targetType: 'PROPERTY_DOCUMENT',
          targetId: doc.id,
          metadata: {
            propertyId: property.id,
            reason,
            purged,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return {
        propertyVersion: updatedProp.version,
        document: toSafeDocumentDto(updatedDoc),
      };
    });
  }

  async softDeleteMedia(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly mediaId: string;
    readonly dto: ArchiveOrDeleteAssetDto;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.mediaId, 'mediaId');
    const access =
      params.mode === 'INTERNAL'
        ? await this.authorizationService.getBranchScopedAssignments(
            params.actorUserId,
          )
        : undefined;

    return this.prisma.$transaction(async (tx) => {
      const property = await lockPropertyForLifecycle(tx, params.propertyId);
      if (params.mode === 'OWNER') {
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );
      } else {
        const branch = await tx.branch.findUnique({
          where: { id: property.branchId },
          select: { id: true, isActive: true },
        });
        this.accessPolicy.assertInternalBranchPermission(
          access!,
          'property:create:on_behalf',
          property.branchId,
          branch,
        );
      }

      if (property.version !== params.dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      await tx.$queryRaw`
        SELECT "id" FROM "app"."legal_holds"
        WHERE "property_id" = ${property.id}::uuid
        ORDER BY "id" ASC
        FOR SHARE
      `;

      await tx.$queryRaw`
        SELECT "id" FROM "app"."property_media"
        WHERE "id" = ${params.mediaId}::uuid
        FOR UPDATE
      `;
      const media = await tx.propertyMedia.findUnique({
        where: { id: params.mediaId },
      });
      if (
        !media ||
        media.propertyId !== property.id ||
        media.deletedAt !== null
      ) {
        throw new NotFoundException('Property media not found.');
      }

      const keyPairs = collectMediaVaultPairs(media);
      const hasHold = await hasAnyEffectiveCoverageForKeys(tx, keyPairs);
      if (params.dto.requestPurge && (property.legalHold || hasHold)) {
        throw new ConflictException(
          'Media cannot be purged while an active legal hold applies.',
        );
      }

      const now = new Date();
      const purgeVault = Boolean(params.dto.requestPurge);

      await tx.propertyMedia.update({
        where: { id: media.id },
        data: {
          deletedAt: now,
          deletedByUserId: params.actorUserId,
          isCover: false,
          cleanBucket: null,
          cleanObjectKey: null,
          cleanVersionId: null,
          pendingCleanBucket: null,
          pendingCleanObjectKey: null,
          promotionToken: null,
          promotionLeaseExpiresAt: null,
          ...(purgeVault
            ? {
                stagingBucket: null,
                stagingObjectKey: null,
                stagingVersionId: null,
                sanitizedBucket: null,
                sanitizedObjectKey: null,
                sanitizedVersionId: null,
                purgedAt: now,
              }
            : {}),
        },
      });

      if (purgeVault) {
        for (const pair of keyPairs.sort((a, b) =>
          `${a.bucket}:${a.objectKey}`.localeCompare(
            `${b.bucket}:${b.objectKey}`,
          ),
        )) {
          const rows = await tx.$queryRaw<
            Array<{
              active_ref_count: number;
              status: string;
              writer_sealed: boolean;
              capability_usable_until: Date | null;
            }>
          >`
            SELECT "active_ref_count", "status", "writer_sealed", "capability_usable_until"
            FROM "app"."stage34_lock_object_key"(${pair.bucket}, ${pair.objectKey})
          `;
          const k = rows[0];
          if (
            k &&
            k.active_ref_count === 0 &&
            k.status === 'ACTIVE' &&
            (k.writer_sealed ||
              (k.capability_usable_until !== null &&
                k.capability_usable_until <= now))
          ) {
            const keyIdRows = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT "app"."stage34_prepare_key_for_deletion"(
                ${pair.bucket},
                ${pair.objectKey}
              ) AS "id"
            `;
            await tx.$executeRaw`
              INSERT INTO "app"."object_deletion_jobs" (
                "object_key_id", "bucket", "object_key", "reason", "status", "updated_at"
              ) VALUES (
                ${keyIdRows[0].id}::uuid,
                ${pair.bucket},
                ${pair.objectKey},
                'MEDIA_PURGE'::"app"."ObjectDeletionReason",
                'PENDING'::"app"."ObjectDeletionJobStatus",
                now()
              )
              ON CONFLICT DO NOTHING
            `;
          }
        }
      }

      const editEffect = this.lifecyclePolicy.evaluateMaterialEditEffect({
        property,
        isMaterialEdit: true,
      });

      const updatedProp = await tx.property.update({
        where: { id: property.id },
        data: {
          ...buildPropertyTransitionResetData(editEffect),
          version: { increment: 1 },
        },
        select: { version: true },
      });

      await finalizeMaterialEditTransitionSideEffects({
        tx,
        effect: editEffect,
        propertyId: property.id,
        actorUserId: params.actorUserId,
        fromPublicationStatus: property.publicationStatus,
        fromTransactionStatus: property.transactionStatus,
        expiryCycleSeq: property.expiryCycleSeq,
        detail: `Media deleted: ${normalizeRequiredText(params.dto.reason, 'reason', 500)}`,
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: purgeVault
            ? 'PROPERTY_MEDIA_DELETED_AND_PURGE_QUEUED'
            : 'PROPERTY_MEDIA_SOFT_DELETED',
          targetType: 'PROPERTY_MEDIA',
          targetId: media.id,
          metadata: { propertyId: property.id, purgeVault },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return { deleted: true, propertyVersion: updatedProp.version };
    });
  }

  /**
   * Publication-gated public media delivery: enforces the authoritative Stage 3.5
   * PublicVisibilityPolicy (active marketplace OR eligible sold-showcase parent property)
   * AND processed + EXIF-stripped + APPROVED clean-vault media checks.
   */
  async getPublicMediaAccessUrl(params: {
    readonly propertyId: string;
    readonly mediaId: string;
  }) {
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.mediaId, 'mediaId');

    const media = await this.prisma.propertyMedia.findUnique({
      where: { id: params.mediaId },
      include: {
        property: {
          select: {
            id: true,
            publicationStatus: true,
            transactionStatus: true,
            purpose: true,
            allowPublicSoldShowcase: true,
            deletedAt: true,
          },
        },
      },
    });

    if (
      !media ||
      media.propertyId !== params.propertyId ||
      !this.publicVisibilityPolicy.isPublicMediaEligible({
        property: media.property,
        media,
      }) ||
      !media.cleanBucket ||
      !media.cleanObjectKey
    ) {
      throw new NotFoundException('Published media item not found.');
    }

    return this.storage.createPresignedDownloadUrl({
      bucket: media.cleanBucket,
      objectKey: media.cleanObjectKey,
      versionId: media.cleanVersionId,
      contentDisposition: 'inline',
      downloadFileName: `media-${media.id}`,
      expiresInSeconds: this.presignedDownloadTtlSeconds,
    });
  }

  async getOwnerOrInternalMediaAccessUrl(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly mediaId: string;
    readonly mode: 'OWNER' | 'INTERNAL';
  }) {
    await this.assertCanReadPropertyAssets(params);
    assertUuid(params.mediaId, 'mediaId');

    const media = await this.prisma.propertyMedia.findUnique({
      where: { id: params.mediaId },
    });
    if (
      !media ||
      media.propertyId !== params.propertyId ||
      media.deletedAt !== null
    ) {
      throw new NotFoundException('Property media not found.');
    }

    const bucket = media.cleanBucket ?? media.sanitizedBucket;
    const key = media.cleanObjectKey ?? media.sanitizedObjectKey;
    const versionId = media.cleanVersionId ?? media.sanitizedVersionId;

    if (!bucket || !key || !media.exifStripped) {
      throw new ConflictException(
        'Sanitized media asset is not yet available for access.',
      );
    }

    return this.storage.createPresignedDownloadUrl({
      bucket,
      objectKey: key,
      versionId,
      contentDisposition: 'inline',
      downloadFileName: `media-${media.id}`,
      expiresInSeconds: this.presignedDownloadTtlSeconds,
    });
  }

  /**
   * Standard document download always serves the sanitized CDR derivative.
   * Explicitly denies BROKER access to CITIZENSHIP_ID documents.
   */
  async getSanitizedDocumentDownloadUrl(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly documentId: string;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.documentId, 'documentId');

    const property = await this.prisma.property.findUnique({
      where: { id: params.propertyId },
      select: {
        id: true,
        ownerUserId: true,
        branchId: true,
        publicationStatus: true,
        transactionStatus: true,
        version: true,
        deletedAt: true,
      },
    });

    if (params.mode === 'OWNER') {
      const actor = await this.prisma.user.findUnique({
        where: { id: params.actorUserId },
        select: { id: true, userCategory: true, status: true, deletedAt: true },
      });
      this.accessPolicy.assertActiveCustomerActor(actor);
      this.accessPolicy.assertCustomerOwnsActiveProperty(
        property,
        params.actorUserId,
      );
    } else {
      if (!property) {
        throw new NotFoundException('Property not found.');
      }
      const access = await this.authorizationService.getBranchScopedAssignments(
        params.actorUserId,
      );
      const branch = await this.prisma.branch.findUnique({
        where: { id: property.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:document:download',
        property.branchId,
        branch,
      );

      // Check BROKER citizenship restriction before doc lookup / inside check
      const docMeta = await this.prisma.propertyDocument.findUnique({
        where: { id: params.documentId },
        select: {
          id: true,
          propertyId: true,
          documentType: true,
          isArchived: true,
        },
      });
      if (
        !docMeta ||
        docMeta.propertyId !== params.propertyId ||
        docMeta.isArchived
      ) {
        throw new NotFoundException('Property document not found.');
      }

      if (SENSITIVE_CITIZENSHIP_TYPES.has(docMeta.documentType)) {
        const hasNonBrokerDocAccess = access.assignments.some(
          (a) =>
            a.roleCode !== 'BROKER' &&
            a.permissionCodes.has('property:document:download') &&
            (a.isGlobal ||
              (a.branchId === property.branchId && a.branchIsActive === true)),
        );
        if (!hasNonBrokerDocAccess) {
          throw new ForbiddenException(
            'Assigned brokers are prohibited from downloading CITIZENSHIP_ID documents.',
          );
        }
      }
    }

    const doc = await this.prisma.propertyDocument.findUnique({
      where: { id: params.documentId },
    });
    if (!doc || doc.propertyId !== params.propertyId || doc.isArchived) {
      throw new NotFoundException('Property document not found.');
    }

    if (
      params.mode === 'OWNER' &&
      SENSITIVE_CITIZENSHIP_TYPES.has(doc.documentType)
    ) {
      throw new ForbiddenException(
        'Citizenship documents are not downloadable via owner routes.',
      );
    }

    // Fail-closed: NEVER serve raw original PDF via standard download
    if (
      !doc.cdrApplied ||
      !doc.derivedSanitizedBucket ||
      !doc.derivedSanitizedObjectKey
    ) {
      throw new ConflictException(
        'Sanitized document derivative is unavailable; raw evidence cannot be served on standard download.',
      );
    }

    await this.auditService.logAction({
      actorUserId: params.actorUserId,
      action: 'PROPERTY_DOCUMENT_SANITIZED_DOWNLOAD_URL_ISSUED',
      targetType: 'PROPERTY_DOCUMENT',
      targetId: doc.id,
      metadata: {
        propertyId: doc.propertyId,
        documentType: doc.documentType,
        mode: params.mode,
      },
      ipAddress: params.requestMeta?.ipAddress ?? null,
      userAgent: params.requestMeta?.userAgent ?? null,
    });

    return this.storage.createPresignedDownloadUrl({
      bucket: doc.derivedSanitizedBucket,
      objectKey: doc.derivedSanitizedObjectKey,
      versionId: doc.derivedSanitizedVersionId,
      contentDisposition: 'attachment',
      downloadFileName: `sanitized-${doc.documentType.toLowerCase()}-${doc.id}`,
      expiresInSeconds: this.presignedDownloadTtlSeconds,
    });
  }

  /**
   * Dedicated raw un-sanitized original evidence access requiring explicit `property:document:read_raw_evidence`.
   */
  async getRawEvidenceDownloadUrl(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly documentId: string;
    readonly requestMeta?: RequestMeta;
  }) {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');
    assertUuid(params.documentId, 'documentId');

    const property = await this.prisma.property.findUnique({
      where: { id: params.propertyId },
      select: { id: true, branchId: true },
    });
    if (!property) {
      throw new NotFoundException('Property not found.');
    }

    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );
    const branch = await this.prisma.branch.findUnique({
      where: { id: property.branchId },
      select: { id: true, isActive: true },
    });

    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:document:read_raw_evidence',
      property.branchId,
      branch,
    );

    const doc = await this.prisma.propertyDocument.findUnique({
      where: { id: params.documentId },
    });
    if (!doc || doc.propertyId !== params.propertyId) {
      throw new NotFoundException('Property document not found.');
    }

    if (!doc.storageBucket || !doc.objectKey || doc.purgedAt !== null) {
      throw new NotFoundException('Original evidence object has been purged.');
    }

    await this.auditService.logAction({
      actorUserId: params.actorUserId,
      action: 'DOCUMENT_RAW_EVIDENCE_ACCESSED',
      targetType: 'PROPERTY_DOCUMENT',
      targetId: doc.id,
      metadata: {
        propertyId: doc.propertyId,
        branchId: property.branchId,
        documentType: doc.documentType,
      },
      ipAddress: params.requestMeta?.ipAddress ?? null,
      userAgent: params.requestMeta?.userAgent ?? null,
    });

    return this.storage.createPresignedDownloadUrl({
      bucket: doc.storageBucket,
      objectKey: doc.objectKey,
      versionId: doc.storageVersionId,
      contentDisposition: 'attachment',
      downloadFileName: `raw-evidence-${doc.documentType.toLowerCase()}-${doc.id}`,
      expiresInSeconds: this.presignedDownloadTtlSeconds,
    });
  }

  private async assertCanReadPropertyAssets(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly mode: 'OWNER' | 'INTERNAL';
  }): Promise<{ readonly isBrokerOnlyInBranch: boolean }> {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');

    const property = await this.prisma.property.findUnique({
      where: { id: params.propertyId },
      select: {
        id: true,
        ownerUserId: true,
        branchId: true,
        publicationStatus: true,
        transactionStatus: true,
        version: true,
        deletedAt: true,
      },
    });

    if (params.mode === 'OWNER') {
      const actor = await this.prisma.user.findUnique({
        where: { id: params.actorUserId },
        select: { id: true, userCategory: true, status: true, deletedAt: true },
      });
      this.accessPolicy.assertActiveCustomerActor(actor);
      this.accessPolicy.assertCustomerOwnsActiveProperty(
        property,
        params.actorUserId,
      );
      return { isBrokerOnlyInBranch: false };
    }

    if (!property) {
      throw new NotFoundException('Property not found.');
    }

    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );
    const branch = await this.prisma.branch.findUnique({
      where: { id: property.branchId },
      select: { id: true, isActive: true },
    });

    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:read:internal',
      property.branchId,
      branch,
    );

    const hasElevatedOrStaffRead = access.assignments.some(
      (a) =>
        a.roleCode !== 'BROKER' &&
        a.permissionCodes.has('property:read:internal') &&
        (a.isGlobal ||
          (a.branchId === property.branchId && a.branchIsActive === true)),
    );

    return { isBrokerOnlyInBranch: !hasElevatedOrStaffRead };
  }

  private validateDeclaredUploadDto(
    dto: CreateUploadSessionDto,
    normalizedMime: string,
  ): void {
    if (dto.targetKind === UploadTargetKind.PROPERTY_MEDIA) {
      if (!dto.declaredMediaType || dto.declaredDocumentType) {
        throw new BadRequestException(
          'PROPERTY_MEDIA upload requires declaredMediaType only.',
        );
      }
      if (!ALLOWED_MEDIA_DECLARED_MIMES.has(normalizedMime)) {
        throw new BadRequestException(
          'Unsupported media MIME type; allowed: image/jpeg, image/png, image/webp.',
        );
      }
      const maxSize =
        dto.declaredMediaType === PropertyMediaType.FLOOR_PLAN
          ? STAGE34_PROVISIONAL_LIMITS.MAX_FLOORPLAN_BYTES
          : STAGE34_PROVISIONAL_LIMITS.MAX_REGULAR_IMAGE_BYTES;
      if (dto.declaredSizeBytes > maxSize) {
        throw new BadRequestException(
          `Declared size exceeds limit of ${maxSize} bytes for ${dto.declaredMediaType}.`,
        );
      }
      return;
    }

    if (!dto.declaredDocumentType || dto.declaredMediaType) {
      throw new BadRequestException(
        'PROPERTY_DOCUMENT upload requires declaredDocumentType only.',
      );
    }
    if (!ALLOWED_DOC_DECLARED_MIMES.has(normalizedMime)) {
      throw new BadRequestException(
        'Unsupported document MIME type; allowed: application/pdf, image/jpeg, image/png, image/webp.',
      );
    }
    if (!dto.title || !dto.title.trim()) {
      throw new BadRequestException(
        'Document title is required for PROPERTY_DOCUMENT uploads.',
      );
    }
    if (dto.declaredSizeBytes > STAGE34_PROVISIONAL_LIMITS.MAX_PDF_BYTES) {
      throw new BadRequestException(
        `Document size cannot exceed ${STAGE34_PROVISIONAL_LIMITS.MAX_PDF_BYTES} bytes.`,
      );
    }
  }
}

function modeToAccessCheck(mode: 'OWNER' | 'INTERNAL'): 'OWNER' | 'INTERNAL' {
  return mode;
}

function sanitizeFileName(name: string): string {
  const base = path.basename(name.trim()).replace(/[^A-Za-z0-9._-]/g, '_');
  return (base || 'upload.bin').slice(0, 120);
}

function extensionFromMime(mime: string): string {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

function collectDocKeyPairs(doc: {
  storageBucket: string | null;
  objectKey: string | null;
  derivedSanitizedBucket: string | null;
  derivedSanitizedObjectKey: string | null;
}): Array<{ bucket: string; objectKey: string }> {
  const map = new Map<string, { bucket: string; objectKey: string }>();
  if (doc.storageBucket && doc.objectKey) {
    map.set(`${doc.storageBucket}\0${doc.objectKey}`, {
      bucket: doc.storageBucket,
      objectKey: doc.objectKey,
    });
  }
  if (doc.derivedSanitizedBucket && doc.derivedSanitizedObjectKey) {
    map.set(`${doc.derivedSanitizedBucket}\0${doc.derivedSanitizedObjectKey}`, {
      bucket: doc.derivedSanitizedBucket,
      objectKey: doc.derivedSanitizedObjectKey,
    });
  }
  return [...map.values()];
}

function collectMediaVaultPairs(media: {
  sanitizedBucket: string | null;
  sanitizedObjectKey: string | null;
  cleanBucket: string | null;
  cleanObjectKey: string | null;
}): Array<{ bucket: string; objectKey: string }> {
  const map = new Map<string, { bucket: string; objectKey: string }>();
  if (media.sanitizedBucket && media.sanitizedObjectKey) {
    map.set(`${media.sanitizedBucket}\0${media.sanitizedObjectKey}`, {
      bucket: media.sanitizedBucket,
      objectKey: media.sanitizedObjectKey,
    });
  }
  if (media.cleanBucket && media.cleanObjectKey) {
    map.set(`${media.cleanBucket}\0${media.cleanObjectKey}`, {
      bucket: media.cleanBucket,
      objectKey: media.cleanObjectKey,
    });
  }
  return [...map.values()];
}

async function hasAnyEffectiveCoverageForKeys(
  tx: Prisma.TransactionClient,
  pairs: ReadonlyArray<{ bucket: string; objectKey: string }>,
): Promise<boolean> {
  for (const pair of pairs) {
    const rows = await tx.$queryRaw<Array<{ exists_hold: boolean }>>`
      SELECT EXISTS (
        SELECT 1
          FROM "app"."object_versions" ov
          INNER JOIN "app"."legal_hold_coverages" lhc
            ON lhc."object_version_id" = ov."id"
         WHERE ov."bucket" = ${pair.bucket}
           AND ov."object_key" = ${pair.objectKey}
           AND lhc."coverage_status" IN (
             'ACTIVE'::"app"."LegalHoldCoverageStatus",
             'RELEASE_PENDING'::"app"."LegalHoldCoverageStatus",
             'RELEASE_FAILED'::"app"."LegalHoldCoverageStatus"
           )
      ) AS "exists_hold"
    `;
    if (rows[0]?.exists_hold) {
      return true;
    }
  }
  return false;
}
