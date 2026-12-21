import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma/prisma.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  ListingPurpose,
  PaymentFrequency,
  PriceUnit,
  PublicationStatus,
  RentalPeriod,
  StatusHistoryActorType,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import { AuditService } from '../../audit/audit.service.js';
import type { RequestMeta } from '../../auth/auth.service.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import type {
  AmenitySelectionDto,
  CreatePropertyDraftDto,
  InternalCreatePropertyDraftDto,
  InternalUpdatePropertyDraftDto,
  ListAdminPropertiesQueryDto,
  ParcelInputDto,
  RestorePropertyDto,
  SoftDeletePropertyDto,
  UpdatePropertyDraftDto,
} from '../dto/property-crud.dto.js';
import {
  PropertyResponseMapper,
  type InternalPropertyDetailResponseDto,
  type InternalPropertySummaryResponseDto,
  type OwnerPropertyDetailResponseDto,
  type OwnerPropertySummaryResponseDto,
  type PropertyRecordForMapping,
} from '../dto/property-response.dto.js';
import {
  PropertyAccessPolicy,
  type PolicyBranchRecord,
} from '../policies/property-access.policy.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import {
  buildPropertyTransitionResetData,
  finalizeMaterialEditTransitionSideEffects,
} from '../policies/property-mutation-effects.js';
import {
  LandMeasurementService,
  type LandParcelMeasurementResult,
} from './land-measurement.service.js';
import { PROPERTY_ADDRESS_LOCATION_SELECT } from './property-location.service.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SALE_DISALLOWED_PRICE_UNITS = new Set<PriceUnit>([
  PriceUnit.PER_MONTH,
  PriceUnit.PER_YEAR,
  PriceUnit.PER_TERM,
]);

const RENT_LEASE_ALLOWED_PRICE_UNITS = new Set<PriceUnit>([
  PriceUnit.PER_MONTH,
  PriceUnit.PER_YEAR,
  PriceUnit.PER_TERM,
  PriceUnit.TOTAL,
]);

const PROPERTY_TYPE_SELECT = {
  id: true,
  code: true,
  nameEn: true,
  nameNe: true,
  category: true,
  requiresLandMeasurement: true,
  requiresBuiltUpMeasurement: true,
  isActive: true,
} as const;

export const PROPERTY_DETAIL_INCLUDE = {
  propertyType: {
    select: {
      id: true,
      code: true,
      nameEn: true,
      nameNe: true,
      category: true,
      requiresLandMeasurement: true,
      requiresBuiltUpMeasurement: true,
    },
  },
  address: {
    select: PROPERTY_ADDRESS_LOCATION_SELECT,
  },
  landParcels: {
    orderBy: { sortOrder: 'asc' },
    select: {
      id: true,
      parcelLabel: true,
      measurementSystem: true,
      ropani: true,
      aana: true,
      paisa: true,
      daam: true,
      bigha: true,
      kattha: true,
      dhur: true,
      enteredAreaValue: true,
      derivedAreaSqFeet: true,
      canonicalAreaSqMeters: true,
      sheetNumber: true,
      kittaNumber: true,
      sortOrder: true,
    },
  },
  amenities: {
    orderBy: { amenity: { sortOrder: 'asc' } },
    select: {
      amenityId: true,
      valueText: true,
      amenity: {
        select: {
          code: true,
          nameEn: true,
          nameNe: true,
          category: true,
        },
      },
    },
  },
} as const;

const PROPERTY_SUMMARY_SELECT = {
  id: true,
  propertyCode: true,
  slug: true,
  ownerUserId: true,
  createdByUserId: true,
  branchId: true,
  title: true,
  titleNe: true,
  description: true,
  descriptionNe: true,
  purpose: true,
  askingPriceNpr: true,
  priceUnit: true,
  isNegotiable: true,
  rentalPeriod: true,
  paymentFrequency: true,
  securityDepositNpr: true,
  minimumLeaseMonths: true,
  canonicalAreaSqMeters: true,
  derivedAreaSqFeet: true,
  areaDisplaySummary: true,
  builtUpAreaSqFeet: true,
  builtUpAreaSqMeters: true,
  carpetAreaSqFeet: true,
  bedrooms: true,
  bathrooms: true,
  floors: true,
  roadWidthFeet: true,
  facingDirection: true,
  publicationStatus: true,
  transactionStatus: true,
  allowPublicSoldShowcase: true,
  hideExactPinPublicly: true,
  version: true,
  deletedAt: true,
  deletedByUserId: true,
  deletionReason: true,
  createdAt: true,
  updatedAt: true,
  propertyType: {
    select: {
      id: true,
      code: true,
      nameEn: true,
      nameNe: true,
      category: true,
      requiresLandMeasurement: true,
      requiresBuiltUpMeasurement: true,
    },
  },
} as const;

function assertUuid(value: string, fieldName: string): void {
  if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
    throw new BadRequestException(`${fieldName} must be a valid UUID.`);
  }
}

function normalizeRequiredText(
  value: unknown,
  fieldName: string,
  maxLength: number,
): string {
  if (typeof value !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new BadRequestException(`${fieldName} must not be empty.`);
  }
  if (trimmed.length > maxLength) {
    throw new BadRequestException(
      `${fieldName} must not exceed ${maxLength} characters.`,
    );
  }
  return trimmed;
}

function normalizeOptionalText(
  value: unknown,
  fieldName: string,
  maxLength: number,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > maxLength) {
    throw new BadRequestException(
      `${fieldName} must not exceed ${maxLength} characters.`,
    );
  }
  return trimmed;
}

function generateServerIdentifiers(title: string): {
  readonly propertyCode: string;
  readonly slug: string;
} {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const randomSuffix = randomBytes(4).toString('hex').toUpperCase();
  const propertyCode = `RRJP-${ym}-${randomSuffix}`;

  const asciiTitle = title
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140)
    .replace(/-+$/g, '');

  const slugPrefix = asciiTitle || 'property';
  const slug = `${slugPrefix}-${randomSuffix.toLowerCase()}`;

  return { propertyCode, slug };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

interface NormalizedPricingTerms {
  readonly askingPriceNpr: string;
  readonly priceUnit: PriceUnit;
  readonly rentalPeriod: RentalPeriod | null;
  readonly paymentFrequency: PaymentFrequency | null;
  readonly securityDepositNpr: string | null;
  readonly minimumLeaseMonths: number | null;
}

interface ComputedParcelInsertRow extends LandParcelMeasurementResult {
  readonly parcelLabel: string;
  readonly sheetNumber: string | null;
  readonly kittaNumber: string | null;
  readonly sortOrder: number;
}

interface ValidatedAmenityInsertRow {
  readonly amenityId: string;
  readonly valueText: string | null;
}

function hasMaterialDraftUpdate(dto: UpdatePropertyDraftDto): boolean {
  return (
    dto.propertyTypeId !== undefined ||
    dto.title !== undefined ||
    dto.titleNe !== undefined ||
    dto.description !== undefined ||
    dto.descriptionNe !== undefined ||
    dto.purpose !== undefined ||
    dto.askingPriceNpr !== undefined ||
    dto.priceUnit !== undefined ||
    dto.isNegotiable !== undefined ||
    dto.rentalPeriod !== undefined ||
    dto.paymentFrequency !== undefined ||
    dto.securityDepositNpr !== undefined ||
    dto.minimumLeaseMonths !== undefined ||
    dto.builtUpAreaSqFeet !== undefined ||
    dto.carpetAreaSqFeet !== undefined ||
    dto.bedrooms !== undefined ||
    dto.bathrooms !== undefined ||
    dto.floors !== undefined ||
    dto.roadWidthFeet !== undefined ||
    dto.facingDirection !== undefined
  );
}

@Injectable()
export class PropertiesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LandMeasurementService)
    private readonly landMeasurementService: LandMeasurementService,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(PropertyAccessPolicy)
    private readonly accessPolicy: PropertyAccessPolicy,
    @Inject(PropertyLifecyclePolicy)
    private readonly lifecyclePolicy: PropertyLifecyclePolicy,
  ) {}

  /**
   * Customer-only DRAFT creation. Automatically binds ownerUserId and
   * createdByUserId from session and resolves the single active HQ branch.
   */
  async createCustomerDraft(
    actorUserId: string,
    dto: CreatePropertyDraftDto,
    requestMeta?: RequestMeta,
  ): Promise<OwnerPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');

    const record = await this.executeCreateDraftWithCollisionRetry(
      async (tx) => {
        const actor = await tx.user.findUnique({
          where: { id: actorUserId },
          select: {
            id: true,
            userCategory: true,
            status: true,
            deletedAt: true,
          },
        });
        this.accessPolicy.assertActiveCustomerActor(actor);

        const hqBranch = await this.resolveUniqueActiveHqBranch(tx);

        return this.createDraftInTransaction({
          tx,
          actorUserId,
          ownerUserId: actorUserId,
          branchId: hqBranch.id,
          dto,
          mode: 'CUSTOMER_SELF',
          requestMeta,
        });
      },
    );

    return PropertyResponseMapper.toOwnerDetail(record);
  }

  /**
   * Internal branch-scoped assisted DRAFT creation on behalf of an active customer.
   */
  async createAssistedDraft(
    actorUserId: string,
    dto: InternalCreatePropertyDraftDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(dto.ownerUserId, 'ownerUserId');
    assertUuid(dto.branchId, 'branchId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const record = await this.executeCreateDraftWithCollisionRetry(
      async (tx) => {
        const targetBranch = await tx.branch.findUnique({
          where: { id: dto.branchId },
          select: { id: true, isActive: true },
        });

        this.accessPolicy.assertInternalBranchPermission(
          access,
          'property:create:on_behalf',
          dto.branchId,
          targetBranch,
        );

        const targetOwner = await tx.user.findUnique({
          where: { id: dto.ownerUserId },
          select: {
            id: true,
            userCategory: true,
            status: true,
            deletedAt: true,
          },
        });
        this.accessPolicy.assertActiveTargetOwner(targetOwner);

        return this.createDraftInTransaction({
          tx,
          actorUserId,
          ownerUserId: dto.ownerUserId,
          branchId: dto.branchId,
          dto,
          mode: 'INTERNAL_ASSISTED',
          internalAssistanceNote: normalizeOptionalText(
            dto.internalAssistanceNote,
            'internalAssistanceNote',
            250,
          ),
          requestMeta,
        });
      },
    );

    return PropertyResponseMapper.toInternalDetail(record);
  }

  async listOwnerProperties(
    actorUserId: string,
  ): Promise<readonly OwnerPropertySummaryResponseDto[]> {
    assertUuid(actorUserId, 'actorUserId');

    const actor = await this.prisma.user.findUnique({
      where: { id: actorUserId },
      select: {
        id: true,
        userCategory: true,
        status: true,
        deletedAt: true,
      },
    });
    this.accessPolicy.assertActiveCustomerActor(actor);

    const rows = await this.prisma.property.findMany({
      where: {
        ownerUserId: actorUserId,
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      select: PROPERTY_SUMMARY_SELECT,
    });

    return rows.map((row) => PropertyResponseMapper.toOwnerSummary(row));
  }

  async getOwnerProperty(
    actorUserId: string,
    propertyId: string,
  ): Promise<OwnerPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const actor = await this.prisma.user.findUnique({
      where: { id: actorUserId },
      select: {
        id: true,
        userCategory: true,
        status: true,
        deletedAt: true,
      },
    });
    this.accessPolicy.assertActiveCustomerActor(actor);

    const row = await this.prisma.property.findUnique({
      where: { id: propertyId },
      include: PROPERTY_DETAIL_INCLUDE,
    });

    this.accessPolicy.assertCustomerOwnsActiveProperty(row, actorUserId);
    if (!row) {
      throw new NotFoundException('Property not found.');
    }

    return PropertyResponseMapper.toOwnerDetail(row);
  }

  async listInternalProperties(
    actorUserId: string,
    query: ListAdminPropertiesQueryDto,
  ): Promise<readonly InternalPropertySummaryResponseDto[]> {
    assertUuid(actorUserId, 'actorUserId');
    if (query.branchId) {
      assertUuid(query.branchId, 'branchId');
    }

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    if (query.branchId) {
      const targetBranch = await this.prisma.branch.findUnique({
        where: { id: query.branchId },
        select: { id: true, isActive: true },
      });
      this.accessPolicy.assertInternalBranchPermission(
        access,
        'property:read:internal',
        query.branchId,
        targetBranch,
      );
    } else if (
      !access.assignments.some(
        (a) =>
          a.permissionCodes.has('property:read:internal') &&
          (a.isGlobal || (a.branchId !== null && a.branchIsActive === true)),
      )
    ) {
      throw new ForbiddenException(
        'Insufficient branch-scoped permission (property:read:internal).',
      );
    }

    const hasGlobalRead = access.assignments.some(
      (a) => a.isGlobal && a.permissionCodes.has('property:read:internal'),
    );

    const allowedBranchIds = [
      ...new Set(
        access.assignments
          .filter(
            (a) =>
              a.permissionCodes.has('property:read:internal') &&
              a.branchId !== null &&
              a.branchIsActive === true,
          )
          .map((a) => a.branchId!),
      ),
    ];

    const includeDeleted = Boolean(query.includeDeleted);
    if (includeDeleted) {
      const canSeeDeleted = access.assignments.some(
        (a) =>
          (a.roleCode === 'ADMIN' || a.roleCode === 'SUPER_ADMIN') &&
          a.permissionCodes.has('property:read:internal') &&
          (a.isGlobal ||
            (a.branchIsActive === true &&
              (!query.branchId || a.branchId === query.branchId))),
      );
      if (!canSeeDeleted) {
        throw new ForbiddenException(
          'Only ADMIN or SUPER_ADMIN may query soft-deleted properties.',
        );
      }
    }

    const where: Prisma.PropertyWhereInput = {
      ...(includeDeleted ? {} : { deletedAt: null }),
      ...(query.publicationStatus
        ? { publicationStatus: query.publicationStatus }
        : {}),
      ...(query.branchId
        ? { branchId: query.branchId }
        : hasGlobalRead
          ? { branch: { isActive: true } }
          : { branchId: { in: allowedBranchIds } }),
    };

    const rows = await this.prisma.property.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: PROPERTY_SUMMARY_SELECT,
    });

    return rows.map((row) => PropertyResponseMapper.toInternalSummary(row));
  }

  async getInternalProperty(
    actorUserId: string,
    propertyId: string,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const row = await this.prisma.property.findUnique({
      where: { id: propertyId },
      include: PROPERTY_DETAIL_INCLUDE,
    });

    if (!row) {
      throw new NotFoundException('Property not found.');
    }

    const targetBranch = await this.prisma.branch.findUnique({
      where: { id: row.branchId },
      select: { id: true, isActive: true },
    });

    this.accessPolicy.assertInternalBranchPermission(
      access,
      'property:read:internal',
      row.branchId,
      targetBranch,
    );

    if (row.deletedAt !== null) {
      const canViewDeleted = access.assignments.some(
        (a) =>
          (a.roleCode === 'ADMIN' || a.roleCode === 'SUPER_ADMIN') &&
          a.permissionCodes.has('property:read:internal') &&
          (a.isGlobal ||
            (a.branchId === row.branchId && a.branchIsActive === true)),
      );
      if (!canViewDeleted) {
        throw new NotFoundException('Property not found.');
      }
    }

    return PropertyResponseMapper.toInternalDetail(row);
  }

  async updateOwnerPropertyDraft(
    actorUserId: string,
    propertyId: string,
    dto: UpdatePropertyDraftDto,
    requestMeta?: RequestMeta,
  ): Promise<OwnerPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const record = await this.updatePropertyInTransaction({
      actorUserId,
      propertyId,
      dto,
      mode: 'OWNER',
      requestMeta,
    });

    return PropertyResponseMapper.toOwnerDetail(record);
  }

  async updateInternalPropertyDraft(
    actorUserId: string,
    propertyId: string,
    dto: InternalUpdatePropertyDraftDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const record = await this.updatePropertyInTransaction({
      actorUserId,
      propertyId,
      dto,
      mode: 'INTERNAL_ASSISTED',
      access,
      internalAssistanceNote: normalizeOptionalText(
        dto.internalAssistanceNote,
        'internalAssistanceNote',
        250,
      ),
      requestMeta,
    });

    return PropertyResponseMapper.toInternalDetail(record);
  }

  async replaceOwnerParcels(
    actorUserId: string,
    propertyId: string,
    expectedVersion: number,
    parcels: readonly ParcelInputDto[],
    requestMeta?: RequestMeta,
  ): Promise<OwnerPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const record = await this.replaceParcelsInTransaction({
      actorUserId,
      propertyId,
      expectedVersion,
      parcels,
      mode: 'OWNER',
      requestMeta,
    });

    return PropertyResponseMapper.toOwnerDetail(record);
  }

  async replaceInternalParcels(
    actorUserId: string,
    propertyId: string,
    expectedVersion: number,
    parcels: readonly ParcelInputDto[],
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const record = await this.replaceParcelsInTransaction({
      actorUserId,
      propertyId,
      expectedVersion,
      parcels,
      mode: 'INTERNAL_ASSISTED',
      access,
      requestMeta,
    });

    return PropertyResponseMapper.toInternalDetail(record);
  }

  async replaceOwnerAmenities(
    actorUserId: string,
    propertyId: string,
    expectedVersion: number,
    amenities: readonly AmenitySelectionDto[],
    requestMeta?: RequestMeta,
  ): Promise<OwnerPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const record = await this.replaceAmenitiesInTransaction({
      actorUserId,
      propertyId,
      expectedVersion,
      amenities,
      mode: 'OWNER',
      requestMeta,
    });

    return PropertyResponseMapper.toOwnerDetail(record);
  }

  async replaceInternalAmenities(
    actorUserId: string,
    propertyId: string,
    expectedVersion: number,
    amenities: readonly AmenitySelectionDto[],
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const record = await this.replaceAmenitiesInTransaction({
      actorUserId,
      propertyId,
      expectedVersion,
      amenities,
      mode: 'INTERNAL_ASSISTED',
      access,
      requestMeta,
    });

    return PropertyResponseMapper.toInternalDetail(record);
  }

  async softDeleteOwnerProperty(
    actorUserId: string,
    propertyId: string,
    dto: SoftDeletePropertyDto,
    requestMeta?: RequestMeta,
  ): Promise<{
    readonly id: string;
    readonly deletedAt: string;
    readonly version: number;
  }> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    return this.softDeleteInTransaction({
      actorUserId,
      propertyId,
      dto,
      mode: 'OWNER',
      requestMeta,
    });
  }

  async softDeleteInternalProperty(
    actorUserId: string,
    propertyId: string,
    dto: SoftDeletePropertyDto,
    requestMeta?: RequestMeta,
  ): Promise<{
    readonly id: string;
    readonly deletedAt: string;
    readonly version: number;
  }> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    return this.softDeleteInTransaction({
      actorUserId,
      propertyId,
      dto,
      mode: 'INTERNAL',
      access,
      requestMeta,
    });
  }

  async restoreProperty(
    actorUserId: string,
    propertyId: string,
    dto: RestorePropertyDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyDetailResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const restorationReason = normalizeOptionalText(
      dto.restorationReason,
      'restorationReason',
      500,
    );
    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const restored = await this.prisma.$transaction(async (tx) => {
      const property = await this.lockAndFetchPropertyForMutation(
        tx,
        propertyId,
      );
      if (!property) {
        throw new NotFoundException('Property not found.');
      }

      const targetBranch = await tx.branch.findUnique({
        where: { id: property.branchId },
        select: { id: true, isActive: true },
      });

      this.accessPolicy.assertRestoreAuthorizedAndEligible({
        property,
        access,
        branch: targetBranch,
      });

      if (property.version !== dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
        );
      }

      const fromPubStatus = property.publicationStatus;
      const fromTxnStatus = property.transactionStatus;

      const updated = await tx.property.update({
        where: { id: property.id },
        data: {
          publicationStatus: PublicationStatus.DRAFT,
          transactionStatus: TransactionStatus.NONE,
          submittedAt: null,
          submittedByUserId: null,
          approvedAt: null,
          approvedByUserId: null,
          approvedReviewId: null,
          publishedAt: null,
          publishedByUserId: null,
          expiresAt: null,
          expiryReminder14dQueuedAt: null,
          expiryReminder7dQueuedAt: null,
          isFeatured: false,
          featuredRank: null,
          featuredUntil: null,
          deletedAt: null,
          deletedByUserId: null,
          deletionReason: null,
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      await tx.propertyStatusHistory.create({
        data: {
          propertyId: updated.id,
          actorType: StatusHistoryActorType.USER,
          changedByUserId: actorUserId,
          fromPublicationStatus: fromPubStatus,
          toPublicationStatus: PublicationStatus.DRAFT,
          fromTransactionStatus: fromTxnStatus,
          toTransactionStatus: TransactionStatus.NONE,
          reasonCode: 'PROPERTY_SOFT_DELETE_RESTORED',
          reasonDetail:
            restorationReason ?? 'Restored by administrator to DRAFT',
          metadata: {
            branchId: updated.branchId,
            preservedExpiryCycleSeq: updated.expiryCycleSeq,
            newVersion: updated.version,
          },
        },
      });

      await this.auditService.logAction(
        {
          actorUserId,
          action: 'PROPERTY_RESTORED',
          targetType: 'PROPERTY',
          targetId: updated.id,
          metadata: {
            propertyCode: updated.propertyCode,
            branchId: updated.branchId,
            fromPublicationStatus: fromPubStatus,
            fromTransactionStatus: fromTxnStatus,
            toPublicationStatus: updated.publicationStatus,
            toTransactionStatus: updated.transactionStatus,
            version: updated.version,
            hasReason: restorationReason !== null,
          },
          ipAddress: requestMeta?.ipAddress ?? null,
          userAgent: requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated;
    });

    return PropertyResponseMapper.toInternalDetail(restored);
  }

  private async executeCreateDraftWithCollisionRetry<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.prisma.$transaction(fn);
      } catch (error) {
        if (isUniqueConstraintError(error) && attempt < maxAttempts) {
          continue;
        }
        throw error;
      }
    }
    throw new ConflictException(
      'Unable to allocate a unique property identifier; please retry.',
    );
  }

  private async createDraftInTransaction(params: {
    readonly tx: Prisma.TransactionClient;
    readonly actorUserId: string;
    readonly ownerUserId: string;
    readonly branchId: string;
    readonly dto: CreatePropertyDraftDto;
    readonly mode: 'CUSTOMER_SELF' | 'INTERNAL_ASSISTED';
    readonly internalAssistanceNote?: string | null;
    readonly requestMeta?: RequestMeta;
  }): Promise<PropertyRecordForMapping> {
    const { tx, actorUserId, ownerUserId, branchId, dto } = params;

    const propertyType = await tx.propertyType.findUnique({
      where: { id: dto.propertyTypeId },
      select: PROPERTY_TYPE_SELECT,
    });
    if (!propertyType || !propertyType.isActive) {
      throw new BadRequestException(
        'Selected PropertyType does not exist or is inactive.',
      );
    }

    const title = normalizeRequiredText(dto.title, 'title', 200);
    const titleNe = normalizeOptionalText(dto.titleNe, 'titleNe', 200);
    const description = normalizeRequiredText(
      dto.description,
      'description',
      10000,
    );
    const descriptionNe = normalizeOptionalText(
      dto.descriptionNe,
      'descriptionNe',
      10000,
    );
    const facingDirection = normalizeOptionalText(
      dto.facingDirection,
      'facingDirection',
      40,
    );

    const pricing = this.validatePricingAndTerms({
      purpose: dto.purpose,
      askingPriceNpr: dto.askingPriceNpr,
      priceUnit: dto.priceUnit,
      rentalPeriod: dto.rentalPeriod ?? null,
      paymentFrequency: dto.paymentFrequency ?? null,
      securityDepositNpr: dto.securityDepositNpr ?? null,
      minimumLeaseMonths: dto.minimumLeaseMonths ?? null,
    });

    const roadWidthFeet =
      dto.roadWidthFeet !== undefined && dto.roadWidthFeet !== null
        ? this.landMeasurementService.validateRoadWidthFeet(dto.roadWidthFeet)
        : null;

    const parcels = this.computeValidatedParcels(
      propertyType,
      dto.parcels ?? [],
    );

    const areaSummary = this.landMeasurementService.computePropertyAreaSummary({
      requiresLandMeasurement: propertyType.requiresLandMeasurement,
      requiresBuiltUpMeasurement: propertyType.requiresBuiltUpMeasurement,
      parcels,
      builtUpAreaSqFeet: dto.builtUpAreaSqFeet ?? null,
      carpetAreaSqFeet: dto.carpetAreaSqFeet ?? null,
    });

    this.landMeasurementService.validatePriceUnitCompatibility({
      requiresLandMeasurement: propertyType.requiresLandMeasurement,
      requiresBuiltUpMeasurement: propertyType.requiresBuiltUpMeasurement,
      canonicalAreaSqMeters: areaSummary.canonicalAreaSqMeters,
      priceUnit: pricing.priceUnit,
    });

    const validatedAmenities = await this.validateAndDeduplicateAmenities(
      tx,
      dto.amenities ?? [],
    );

    const { propertyCode, slug } = generateServerIdentifiers(title);

    const created = await tx.property.create({
      data: {
        propertyCode,
        slug,
        ownerUserId,
        createdByUserId: actorUserId,
        branchId,
        propertyTypeId: propertyType.id,
        title,
        titleNe,
        description,
        descriptionNe,
        purpose: dto.purpose,
        askingPriceNpr: pricing.askingPriceNpr,
        priceUnit: pricing.priceUnit,
        isNegotiable: dto.isNegotiable ?? true,
        rentalPeriod: pricing.rentalPeriod,
        paymentFrequency: pricing.paymentFrequency,
        securityDepositNpr: pricing.securityDepositNpr,
        minimumLeaseMonths: pricing.minimumLeaseMonths,
        canonicalAreaSqMeters: areaSummary.canonicalAreaSqMeters,
        derivedAreaSqFeet: areaSummary.derivedAreaSqFeet,
        areaDisplaySummary: areaSummary.areaDisplaySummary,
        builtUpAreaSqFeet: areaSummary.builtUpAreaSqFeet,
        builtUpAreaSqMeters: areaSummary.builtUpAreaSqMeters,
        carpetAreaSqFeet: areaSummary.carpetAreaSqFeet,
        bedrooms: dto.bedrooms ?? null,
        bathrooms: dto.bathrooms ?? null,
        floors: dto.floors ?? null,
        roadWidthFeet,
        facingDirection,
        publicationStatus: PublicationStatus.DRAFT,
        transactionStatus: TransactionStatus.NONE,
        allowPublicSoldShowcase: dto.allowPublicSoldShowcase ?? true,
        hideExactPinPublicly: true,
        ...(parcels.length > 0
          ? {
              landParcels: {
                create: parcels.map((p) => ({
                  parcelLabel: p.parcelLabel,
                  measurementSystem: p.measurementSystem,
                  ropani: p.ropani,
                  aana: p.aana,
                  paisa: p.paisa,
                  daam: p.daam,
                  bigha: p.bigha,
                  kattha: p.kattha,
                  dhur: p.dhur,
                  enteredAreaValue: p.enteredAreaValue,
                  derivedAreaSqFeet: p.derivedAreaSqFeet,
                  canonicalAreaSqMeters: p.canonicalAreaSqMeters,
                  sheetNumber: p.sheetNumber,
                  kittaNumber: p.kittaNumber,
                  sortOrder: p.sortOrder,
                })),
              },
            }
          : {}),
        ...(validatedAmenities.length > 0
          ? {
              amenities: {
                create: validatedAmenities.map((a) => ({
                  amenityId: a.amenityId,
                  valueText: a.valueText,
                })),
              },
            }
          : {}),
      },
      include: PROPERTY_DETAIL_INCLUDE,
    });

    const reasonCode =
      params.mode === 'CUSTOMER_SELF'
        ? 'PROPERTY_DRAFT_CREATED'
        : 'PROPERTY_DRAFT_CREATED_ON_BEHALF';

    await tx.propertyStatusHistory.create({
      data: {
        propertyId: created.id,
        actorType: StatusHistoryActorType.USER,
        changedByUserId: actorUserId,
        fromPublicationStatus: null,
        toPublicationStatus: PublicationStatus.DRAFT,
        fromTransactionStatus: null,
        toTransactionStatus: TransactionStatus.NONE,
        reasonCode,
        reasonDetail:
          params.internalAssistanceNote ??
          (params.mode === 'CUSTOMER_SELF'
            ? 'Customer created property draft'
            : 'Internal assisted property draft created'),
        metadata: {
          branchId: created.branchId,
          propertyTypeCode: propertyType.code,
          parcelCount: parcels.length,
          amenityCount: validatedAmenities.length,
        },
      },
    });

    await this.auditService.logAction(
      {
        actorUserId,
        action: reasonCode,
        targetType: 'PROPERTY',
        targetId: created.id,
        metadata: {
          propertyCode: created.propertyCode,
          branchId: created.branchId,
          ownerUserId: created.ownerUserId,
          propertyTypeCode: propertyType.code,
          purpose: created.purpose,
          parcelCount: parcels.length,
          amenityCount: validatedAmenities.length,
          hasAssistanceNote: Boolean(params.internalAssistanceNote),
        },
        ipAddress: params.requestMeta?.ipAddress ?? null,
        userAgent: params.requestMeta?.userAgent ?? null,
      },
      tx,
    );

    return created;
  }

  private async updatePropertyInTransaction(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly dto: UpdatePropertyDraftDto;
    readonly mode: 'OWNER' | 'INTERNAL_ASSISTED';
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
    readonly internalAssistanceNote?: string | null;
    readonly requestMeta?: RequestMeta;
  }): Promise<PropertyRecordForMapping> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertMutationActorAuthorized(
        tx,
        params.actorUserId,
        params.mode,
      );

      const lockedProperty = await this.lockAndFetchPropertyForMutation(
        tx,
        params.propertyId,
      );

      const property = await this.assertCanMutateProperty({
        tx,
        property: lockedProperty,
        actorUserId: params.actorUserId,
        mode: params.mode,
        permissionCode: 'property:create:on_behalf',
        access: params.access,
      });

      const isMaterialEdit = hasMaterialDraftUpdate(params.dto);
      const editEffect = this.lifecyclePolicy.evaluateMaterialEditEffect({
        property,
        isMaterialEdit,
      });

      if (property.version !== params.dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      const nextPropertyTypeId =
        params.dto.propertyTypeId ?? property.propertyTypeId;
      const propertyType =
        params.dto.propertyTypeId !== undefined &&
        params.dto.propertyTypeId !== property.propertyTypeId
          ? await tx.propertyType.findUnique({
              where: { id: nextPropertyTypeId },
              select: PROPERTY_TYPE_SELECT,
            })
          : property.propertyType;

      if (!propertyType || !propertyType.isActive) {
        throw new BadRequestException(
          'Selected PropertyType does not exist or is inactive.',
        );
      }

      const nextTitle =
        params.dto.title !== undefined
          ? normalizeRequiredText(params.dto.title, 'title', 200)
          : property.title;
      const nextTitleNe =
        params.dto.titleNe !== undefined
          ? normalizeOptionalText(params.dto.titleNe, 'titleNe', 200)
          : property.titleNe;
      const nextDescription =
        params.dto.description !== undefined
          ? normalizeRequiredText(params.dto.description, 'description', 10000)
          : property.description;
      const nextDescriptionNe =
        params.dto.descriptionNe !== undefined
          ? normalizeOptionalText(
              params.dto.descriptionNe,
              'descriptionNe',
              10000,
            )
          : property.descriptionNe;
      const nextFacingDirection =
        params.dto.facingDirection !== undefined
          ? normalizeOptionalText(
              params.dto.facingDirection,
              'facingDirection',
              40,
            )
          : property.facingDirection;

      const nextPurpose = params.dto.purpose ?? property.purpose;
      const switchingToSale =
        property.purpose !== ListingPurpose.SALE &&
        nextPurpose === ListingPurpose.SALE;

      const rawRentalPeriod =
        params.dto.rentalPeriod !== undefined
          ? params.dto.rentalPeriod
          : switchingToSale
            ? null
            : property.rentalPeriod;
      const rawPaymentFrequency =
        params.dto.paymentFrequency !== undefined
          ? params.dto.paymentFrequency
          : switchingToSale
            ? null
            : property.paymentFrequency;
      const rawSecurityDeposit =
        params.dto.securityDepositNpr !== undefined
          ? params.dto.securityDepositNpr
          : switchingToSale
            ? null
            : (property.securityDepositNpr?.toString() ?? null);
      const rawMinimumLease =
        params.dto.minimumLeaseMonths !== undefined
          ? params.dto.minimumLeaseMonths
          : switchingToSale
            ? null
            : property.minimumLeaseMonths;

      const pricing = this.validatePricingAndTerms({
        purpose: nextPurpose,
        askingPriceNpr:
          params.dto.askingPriceNpr ?? property.askingPriceNpr.toString(),
        priceUnit: params.dto.priceUnit ?? property.priceUnit,
        rentalPeriod: rawRentalPeriod,
        paymentFrequency: rawPaymentFrequency,
        securityDepositNpr: rawSecurityDeposit,
        minimumLeaseMonths: rawMinimumLease,
      });

      const nextRoadWidthFeet =
        params.dto.roadWidthFeet !== undefined
          ? params.dto.roadWidthFeet !== null
            ? this.landMeasurementService.validateRoadWidthFeet(
                params.dto.roadWidthFeet,
              )
            : null
          : (property.roadWidthFeet?.toString() ?? null);

      await tx.$queryRaw`
        SELECT "id"
        FROM "app"."land_parcels"
        WHERE "property_id" = ${property.id}::uuid
        ORDER BY "id" ASC
        FOR UPDATE
      `;

      const existingParcels = await tx.landParcel.findMany({
        where: { propertyId: property.id },
        orderBy: { sortOrder: 'asc' },
        select: {
          measurementSystem: true,
          ropani: true,
          aana: true,
          paisa: true,
          daam: true,
          bigha: true,
          kattha: true,
          dhur: true,
          enteredAreaValue: true,
          canonicalAreaSqMeters: true,
          derivedAreaSqFeet: true,
        },
      });

      const areaSummary =
        this.landMeasurementService.computePropertyAreaSummary({
          requiresLandMeasurement: propertyType.requiresLandMeasurement,
          requiresBuiltUpMeasurement: propertyType.requiresBuiltUpMeasurement,
          parcels: existingParcels.map((p) => ({
            measurementSystem: p.measurementSystem,
            ropani: p.ropani,
            aana: p.aana?.toString() ?? null,
            paisa: p.paisa?.toString() ?? null,
            daam: p.daam?.toString() ?? null,
            bigha: p.bigha,
            kattha: p.kattha?.toString() ?? null,
            dhur: p.dhur?.toString() ?? null,
            enteredAreaValue: p.enteredAreaValue?.toString() ?? null,
            canonicalAreaSqMeters: p.canonicalAreaSqMeters.toString(),
            derivedAreaSqFeet: p.derivedAreaSqFeet.toString(),
          })),
          builtUpAreaSqFeet:
            params.dto.builtUpAreaSqFeet !== undefined
              ? params.dto.builtUpAreaSqFeet
              : (property.builtUpAreaSqFeet?.toString() ?? null),
          carpetAreaSqFeet:
            params.dto.carpetAreaSqFeet !== undefined
              ? params.dto.carpetAreaSqFeet
              : (property.carpetAreaSqFeet?.toString() ?? null),
        });

      this.landMeasurementService.validatePriceUnitCompatibility({
        requiresLandMeasurement: propertyType.requiresLandMeasurement,
        requiresBuiltUpMeasurement: propertyType.requiresBuiltUpMeasurement,
        canonicalAreaSqMeters: areaSummary.canonicalAreaSqMeters,
        priceUnit: pricing.priceUnit,
      });

      const fromPublicationStatus = property.publicationStatus;
      const fromTransactionStatus = property.transactionStatus;
      const resetFields = buildPropertyTransitionResetData(editEffect);

      const updated = await tx.property.update({
        where: { id: property.id },
        data: {
          propertyTypeId: propertyType.id,
          title: nextTitle,
          titleNe: nextTitleNe,
          description: nextDescription,
          descriptionNe: nextDescriptionNe,
          purpose: nextPurpose,
          askingPriceNpr: pricing.askingPriceNpr,
          priceUnit: pricing.priceUnit,
          isNegotiable: params.dto.isNegotiable ?? property.isNegotiable,
          rentalPeriod: pricing.rentalPeriod,
          paymentFrequency: pricing.paymentFrequency,
          securityDepositNpr: pricing.securityDepositNpr,
          minimumLeaseMonths: pricing.minimumLeaseMonths,
          canonicalAreaSqMeters: areaSummary.canonicalAreaSqMeters,
          derivedAreaSqFeet: areaSummary.derivedAreaSqFeet,
          areaDisplaySummary: areaSummary.areaDisplaySummary,
          builtUpAreaSqFeet: areaSummary.builtUpAreaSqFeet,
          builtUpAreaSqMeters: areaSummary.builtUpAreaSqMeters,
          carpetAreaSqFeet: areaSummary.carpetAreaSqFeet,
          bedrooms:
            params.dto.bedrooms !== undefined
              ? params.dto.bedrooms
              : property.bedrooms,
          bathrooms:
            params.dto.bathrooms !== undefined
              ? params.dto.bathrooms
              : property.bathrooms,
          floors:
            params.dto.floors !== undefined
              ? params.dto.floors
              : property.floors,
          roadWidthFeet: nextRoadWidthFeet,
          facingDirection: nextFacingDirection,
          allowPublicSoldShowcase:
            params.dto.allowPublicSoldShowcase ??
            property.allowPublicSoldShowcase,
          ...resetFields,
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      await finalizeMaterialEditTransitionSideEffects({
        tx,
        effect: editEffect,
        propertyId: updated.id,
        actorUserId: params.actorUserId,
        fromPublicationStatus,
        fromTransactionStatus,
        expiryCycleSeq: property.expiryCycleSeq,
        detail:
          editEffect === 'REAPPROVE_TO_DRAFT'
            ? (params.internalAssistanceNote ??
              'Material property update triggered reapproval to DRAFT')
            : (params.internalAssistanceNote ??
              'Rejected listing edited and returned to DRAFT'),
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'PROPERTY_DRAFT_UPDATED',
          targetType: 'PROPERTY',
          targetId: updated.id,
          metadata: {
            propertyCode: updated.propertyCode,
            branchId: updated.branchId,
            actorMode: params.mode,
            transitionEffect: editEffect,
            reopenedFromRejected: editEffect === 'REOPEN_REJECTED_TO_DRAFT',
            reapprovalTriggered: editEffect === 'REAPPROVE_TO_DRAFT',
            version: updated.version,
            hasAssistanceNote: Boolean(params.internalAssistanceNote),
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated as PropertyRecordForMapping;
    });
  }

  private async replaceParcelsInTransaction(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly expectedVersion: number;
    readonly parcels: readonly ParcelInputDto[];
    readonly mode: 'OWNER' | 'INTERNAL_ASSISTED';
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
    readonly requestMeta?: RequestMeta;
  }): Promise<PropertyRecordForMapping> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertMutationActorAuthorized(
        tx,
        params.actorUserId,
        params.mode,
      );

      const lockedProperty = await this.lockAndFetchPropertyForMutation(
        tx,
        params.propertyId,
      );

      const property = await this.assertCanMutateProperty({
        tx,
        property: lockedProperty,
        actorUserId: params.actorUserId,
        mode: params.mode,
        permissionCode: 'property:create:on_behalf',
        access: params.access,
      });

      const editEffect = this.lifecyclePolicy.evaluateMaterialEditEffect({
        property,
        isMaterialEdit: true,
      });

      if (property.version !== params.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.expectedVersion}, found ${property.version}.`,
        );
      }

      // Deterministic child row locking ordered by ID after parent Property lock
      await tx.$queryRaw`
        SELECT "id"
        FROM "app"."land_parcels"
        WHERE "property_id" = ${property.id}::uuid
        ORDER BY "id" ASC
        FOR UPDATE
      `;

      const computedParcels = this.computeValidatedParcels(
        property.propertyType,
        params.parcels,
      );

      const areaSummary =
        this.landMeasurementService.computePropertyAreaSummary({
          requiresLandMeasurement:
            property.propertyType.requiresLandMeasurement,
          requiresBuiltUpMeasurement:
            property.propertyType.requiresBuiltUpMeasurement,
          parcels: computedParcels,
          builtUpAreaSqFeet: property.builtUpAreaSqFeet?.toString() ?? null,
          carpetAreaSqFeet: property.carpetAreaSqFeet?.toString() ?? null,
        });

      this.landMeasurementService.validatePriceUnitCompatibility({
        requiresLandMeasurement: property.propertyType.requiresLandMeasurement,
        requiresBuiltUpMeasurement:
          property.propertyType.requiresBuiltUpMeasurement,
        canonicalAreaSqMeters: areaSummary.canonicalAreaSqMeters,
        priceUnit: property.priceUnit,
      });

      await tx.landParcel.deleteMany({
        where: { propertyId: property.id },
      });

      if (computedParcels.length > 0) {
        await tx.landParcel.createMany({
          data: computedParcels.map((p) => ({
            propertyId: property.id,
            parcelLabel: p.parcelLabel,
            measurementSystem: p.measurementSystem,
            ropani: p.ropani,
            aana: p.aana,
            paisa: p.paisa,
            daam: p.daam,
            bigha: p.bigha,
            kattha: p.kattha,
            dhur: p.dhur,
            enteredAreaValue: p.enteredAreaValue,
            derivedAreaSqFeet: p.derivedAreaSqFeet,
            canonicalAreaSqMeters: p.canonicalAreaSqMeters,
            sheetNumber: p.sheetNumber,
            kittaNumber: p.kittaNumber,
            sortOrder: p.sortOrder,
          })),
        });
      }

      const fromPublicationStatus = property.publicationStatus;
      const fromTransactionStatus = property.transactionStatus;

      const updated = await tx.property.update({
        where: { id: property.id },
        data: {
          canonicalAreaSqMeters: areaSummary.canonicalAreaSqMeters,
          derivedAreaSqFeet: areaSummary.derivedAreaSqFeet,
          areaDisplaySummary: areaSummary.areaDisplaySummary,
          ...buildPropertyTransitionResetData(editEffect),
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      await finalizeMaterialEditTransitionSideEffects({
        tx,
        effect: editEffect,
        propertyId: updated.id,
        actorUserId: params.actorUserId,
        fromPublicationStatus,
        fromTransactionStatus,
        expiryCycleSeq: property.expiryCycleSeq,
        detail:
          editEffect === 'REAPPROVE_TO_DRAFT'
            ? 'Material parcel update triggered reapproval to DRAFT'
            : 'Rejected listing parcels edited and returned to DRAFT',
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'PROPERTY_PARCELS_UPDATED',
          targetType: 'PROPERTY',
          targetId: updated.id,
          metadata: {
            propertyCode: updated.propertyCode,
            branchId: updated.branchId,
            actorMode: params.mode,
            parcelCount: computedParcels.length,
            canonicalAreaSqMeters: areaSummary.canonicalAreaSqMeters,
            transitionEffect: editEffect,
            reopenedFromRejected: editEffect === 'REOPEN_REJECTED_TO_DRAFT',
            reapprovalTriggered: editEffect === 'REAPPROVE_TO_DRAFT',
            version: updated.version,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated as PropertyRecordForMapping;
    });
  }

  private async replaceAmenitiesInTransaction(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly expectedVersion: number;
    readonly amenities: readonly AmenitySelectionDto[];
    readonly mode: 'OWNER' | 'INTERNAL_ASSISTED';
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
    readonly requestMeta?: RequestMeta;
  }): Promise<PropertyRecordForMapping> {
    return this.prisma.$transaction(async (tx) => {
      await this.assertMutationActorAuthorized(
        tx,
        params.actorUserId,
        params.mode,
      );

      const lockedProperty = await this.lockAndFetchPropertyForMutation(
        tx,
        params.propertyId,
      );

      const property = await this.assertCanMutateProperty({
        tx,
        property: lockedProperty,
        actorUserId: params.actorUserId,
        mode: params.mode,
        permissionCode: 'property:create:on_behalf',
        access: params.access,
      });

      const editEffect = this.lifecyclePolicy.evaluateMaterialEditEffect({
        property,
        isMaterialEdit: true,
      });

      if (property.version !== params.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.expectedVersion}, found ${property.version}.`,
        );
      }

      await tx.$queryRaw`
        SELECT "amenity_id"
        FROM "app"."property_amenities"
        WHERE "property_id" = ${property.id}::uuid
        ORDER BY "amenity_id" ASC
        FOR UPDATE
      `;

      const validatedAmenities = await this.validateAndDeduplicateAmenities(
        tx,
        params.amenities,
      );

      await tx.propertyAmenity.deleteMany({
        where: { propertyId: property.id },
      });

      if (validatedAmenities.length > 0) {
        await tx.propertyAmenity.createMany({
          data: validatedAmenities.map((a) => ({
            propertyId: property.id,
            amenityId: a.amenityId,
            valueText: a.valueText,
          })),
        });
      }

      const fromPublicationStatus = property.publicationStatus;
      const fromTransactionStatus = property.transactionStatus;

      const updated = await tx.property.update({
        where: { id: property.id },
        data: {
          ...buildPropertyTransitionResetData(editEffect),
          version: { increment: 1 },
        },
        include: PROPERTY_DETAIL_INCLUDE,
      });

      await finalizeMaterialEditTransitionSideEffects({
        tx,
        effect: editEffect,
        propertyId: updated.id,
        actorUserId: params.actorUserId,
        fromPublicationStatus,
        fromTransactionStatus,
        expiryCycleSeq: property.expiryCycleSeq,
        detail:
          editEffect === 'REAPPROVE_TO_DRAFT'
            ? 'Material amenity update triggered reapproval to DRAFT'
            : 'Rejected listing amenities edited and returned to DRAFT',
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'PROPERTY_AMENITIES_UPDATED',
          targetType: 'PROPERTY',
          targetId: updated.id,
          metadata: {
            propertyCode: updated.propertyCode,
            branchId: updated.branchId,
            actorMode: params.mode,
            amenityCount: validatedAmenities.length,
            transitionEffect: editEffect,
            reopenedFromRejected: editEffect === 'REOPEN_REJECTED_TO_DRAFT',
            reapprovalTriggered: editEffect === 'REAPPROVE_TO_DRAFT',
            version: updated.version,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return updated as PropertyRecordForMapping;
    });
  }

  private async softDeleteInTransaction(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly dto: SoftDeletePropertyDto;
    readonly mode: 'OWNER' | 'INTERNAL';
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
    readonly requestMeta?: RequestMeta;
  }): Promise<{
    readonly id: string;
    readonly deletedAt: string;
    readonly version: number;
  }> {
    const deletionReason = normalizeRequiredText(
      params.dto.deletionReason,
      'deletionReason',
      500,
    );

    return this.prisma.$transaction(async (tx) => {
      if (params.mode === 'OWNER') {
        await this.assertMutationActorAuthorized(
          tx,
          params.actorUserId,
          'OWNER',
        );
      }

      const property = await this.lockAndFetchPropertyForMutation(
        tx,
        params.propertyId,
      );

      let targetBranch: PolicyBranchRecord | null = null;
      if (params.mode === 'INTERNAL') {
        if (!property) {
          throw new NotFoundException('Property not found.');
        }
        targetBranch = await tx.branch.findUnique({
          where: { id: property.branchId },
          select: { id: true, isActive: true },
        });
      } else {
        this.accessPolicy.assertCustomerOwnsActiveProperty(
          property,
          params.actorUserId,
        );
      }

      this.accessPolicy.assertSoftDeleteAuthorizedAndEligible({
        property,
        mode: params.mode,
        actorUserId: params.actorUserId,
        access: params.access,
        branch: targetBranch,
      });

      if (property.version !== params.dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      const deletedAt = new Date();
      const updated = await tx.property.update({
        where: { id: property.id },
        data: {
          deletedAt,
          deletedByUserId: params.actorUserId,
          deletionReason,
          isFeatured: false,
          featuredRank: null,
          featuredUntil: null,
          version: { increment: 1 },
        },
        select: {
          id: true,
          propertyCode: true,
          branchId: true,
          publicationStatus: true,
          transactionStatus: true,
          deletedAt: true,
          version: true,
        },
      });

      await tx.propertyStatusHistory.create({
        data: {
          propertyId: updated.id,
          actorType: StatusHistoryActorType.USER,
          changedByUserId: params.actorUserId,
          fromPublicationStatus: updated.publicationStatus,
          toPublicationStatus: updated.publicationStatus,
          fromTransactionStatus: updated.transactionStatus,
          toTransactionStatus: updated.transactionStatus,
          reasonCode: 'PROPERTY_SOFT_DELETED',
          reasonDetail: deletionReason,
          metadata: {
            branchId: updated.branchId,
            actorMode: params.mode,
            newVersion: updated.version,
          },
        },
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: 'PROPERTY_SOFT_DELETED',
          targetType: 'PROPERTY',
          targetId: updated.id,
          metadata: {
            propertyCode: updated.propertyCode,
            branchId: updated.branchId,
            actorMode: params.mode,
            publicationStatus: updated.publicationStatus,
            transactionStatus: updated.transactionStatus,
            version: updated.version,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      return {
        id: updated.id,
        deletedAt: deletedAt.toISOString(),
        version: updated.version,
      };
    });
  }

  private async resolveUniqueActiveHqBranch(
    tx: Prisma.TransactionClient,
  ): Promise<{ readonly id: string; readonly code: string }> {
    const hqBranches = await tx.branch.findMany({
      where: {
        isHeadquarters: true,
        isActive: true,
      },
      select: {
        id: true,
        code: true,
      },
      take: 2,
    });

    if (hqBranches.length !== 1) {
      throw new ConflictException(
        'Customer draft creation unavailable: active headquarters branch configuration is missing or ambiguous.',
      );
    }

    return hqBranches[0];
  }

  private validatePricingAndTerms(input: {
    readonly purpose: ListingPurpose;
    readonly askingPriceNpr: string;
    readonly priceUnit: PriceUnit;
    readonly rentalPeriod: RentalPeriod | null;
    readonly paymentFrequency: PaymentFrequency | null;
    readonly securityDepositNpr: string | null;
    readonly minimumLeaseMonths: number | null;
  }): NormalizedPricingTerms {
    const askingPriceNpr = this.landMeasurementService.validateMonetaryDecimal(
      input.askingPriceNpr,
      'askingPriceNpr',
      false,
    );

    if (input.purpose === ListingPurpose.SALE) {
      if (SALE_DISALLOWED_PRICE_UNITS.has(input.priceUnit)) {
        throw new BadRequestException(
          `Price unit ${input.priceUnit} is not permitted for SALE properties.`,
        );
      }
      if (
        input.rentalPeriod !== null ||
        input.paymentFrequency !== null ||
        input.securityDepositNpr !== null ||
        input.minimumLeaseMonths !== null
      ) {
        throw new BadRequestException(
          'Rental terms (rentalPeriod, paymentFrequency, securityDepositNpr, minimumLeaseMonths) must be omitted or null for SALE properties.',
        );
      }

      return {
        askingPriceNpr,
        priceUnit: input.priceUnit,
        rentalPeriod: null,
        paymentFrequency: null,
        securityDepositNpr: null,
        minimumLeaseMonths: null,
      };
    }

    if (!RENT_LEASE_ALLOWED_PRICE_UNITS.has(input.priceUnit)) {
      throw new BadRequestException(
        `Price unit ${input.priceUnit} is not permitted for ${input.purpose} properties.`,
      );
    }
    if (input.rentalPeriod === null || input.paymentFrequency === null) {
      throw new BadRequestException(
        `rentalPeriod and paymentFrequency are required for ${input.purpose} properties.`,
      );
    }

    const securityDepositNpr =
      input.securityDepositNpr !== null
        ? this.landMeasurementService.validateMonetaryDecimal(
            input.securityDepositNpr,
            'securityDepositNpr',
            true,
          )
        : null;

    if (
      input.minimumLeaseMonths !== null &&
      (!Number.isSafeInteger(input.minimumLeaseMonths) ||
        input.minimumLeaseMonths <= 0)
    ) {
      throw new BadRequestException(
        'minimumLeaseMonths must be a positive integer.',
      );
    }

    return {
      askingPriceNpr,
      priceUnit: input.priceUnit,
      rentalPeriod: input.rentalPeriod,
      paymentFrequency: input.paymentFrequency,
      securityDepositNpr,
      minimumLeaseMonths: input.minimumLeaseMonths,
    };
  }

  private computeValidatedParcels(
    propertyType: {
      readonly requiresLandMeasurement: boolean;
      readonly requiresBuiltUpMeasurement: boolean;
    },
    parcels: readonly ParcelInputDto[],
  ): readonly ComputedParcelInsertRow[] {
    const isUnitOnly =
      !propertyType.requiresLandMeasurement &&
      propertyType.requiresBuiltUpMeasurement;

    if (isUnitOnly && parcels.length > 0) {
      throw new BadRequestException(
        'Land parcels are not permitted for unit-only property types.',
      );
    }

    return parcels.map((parcel, index) => {
      const parcelLabel = normalizeRequiredText(
        parcel.parcelLabel,
        `parcels[${index}].parcelLabel`,
        80,
      );
      const sheetNumber = normalizeOptionalText(
        parcel.sheetNumber,
        `parcels[${index}].sheetNumber`,
        60,
      );
      const kittaNumber = normalizeOptionalText(
        parcel.kittaNumber,
        `parcels[${index}].kittaNumber`,
        60,
      );

      const calculated = this.landMeasurementService.calculateParcelMeasurement(
        {
          measurementSystem: parcel.measurementSystem,
          ropani: parcel.ropani,
          aana: parcel.aana,
          paisa: parcel.paisa,
          daam: parcel.daam,
          bigha: parcel.bigha,
          kattha: parcel.kattha,
          dhur: parcel.dhur,
          enteredAreaValue: parcel.enteredAreaValue,
        },
      );

      return {
        ...calculated,
        parcelLabel,
        sheetNumber,
        kittaNumber,
        sortOrder: index,
      };
    });
  }

  private async validateAndDeduplicateAmenities(
    tx: Prisma.TransactionClient,
    amenities: readonly AmenitySelectionDto[],
  ): Promise<readonly ValidatedAmenityInsertRow[]> {
    if (amenities.length === 0) {
      return [];
    }

    const seen = new Set<string>();
    const normalized = amenities.map((item, idx) => {
      assertUuid(item.amenityId, `amenities[${idx}].amenityId`);
      if (seen.has(item.amenityId)) {
        throw new BadRequestException(
          `Duplicate amenityId selection: ${item.amenityId}.`,
        );
      }
      seen.add(item.amenityId);
      return {
        amenityId: item.amenityId,
        valueText: normalizeOptionalText(
          item.valueText,
          `amenities[${idx}].valueText`,
          120,
        ),
      };
    });

    const dbAmenities = await tx.amenity.findMany({
      where: { id: { in: [...seen] } },
      select: { id: true, isActive: true },
    });

    const activeIds = new Set(
      dbAmenities.filter((a) => a.isActive).map((a) => a.id),
    );
    for (const item of normalized) {
      if (!activeIds.has(item.amenityId)) {
        throw new BadRequestException(
          `Amenity ${item.amenityId} does not exist or is inactive.`,
        );
      }
    }

    return normalized;
  }

  private async assertMutationActorAuthorized(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    mode: 'OWNER' | 'INTERNAL_ASSISTED' | 'INTERNAL',
  ): Promise<void> {
    if (mode !== 'OWNER') {
      return;
    }
    const actor = await tx.user.findUnique({
      where: { id: actorUserId },
      select: {
        id: true,
        userCategory: true,
        status: true,
        deletedAt: true,
      },
    });
    this.accessPolicy.assertActiveCustomerActor(actor);
  }

  private async lockAndFetchPropertyForMutation(
    tx: Prisma.TransactionClient,
    propertyId: string,
  ) {
    await tx.$queryRaw`
      SELECT "id"
      FROM "app"."properties"
      WHERE "id" = ${propertyId}::uuid
      FOR UPDATE
    `;

    return tx.property.findUnique({
      where: { id: propertyId },
      select: {
        id: true,
        propertyCode: true,
        slug: true,
        ownerUserId: true,
        createdByUserId: true,
        branchId: true,
        propertyTypeId: true,
        title: true,
        titleNe: true,
        description: true,
        descriptionNe: true,
        purpose: true,
        askingPriceNpr: true,
        priceUnit: true,
        isNegotiable: true,
        rentalPeriod: true,
        paymentFrequency: true,
        securityDepositNpr: true,
        minimumLeaseMonths: true,
        builtUpAreaSqFeet: true,
        carpetAreaSqFeet: true,
        bedrooms: true,
        bathrooms: true,
        floors: true,
        roadWidthFeet: true,
        facingDirection: true,
        publicationStatus: true,
        transactionStatus: true,
        allowPublicSoldShowcase: true,
        hideExactPinPublicly: true,
        expiryCycleSeq: true,
        version: true,
        deletedAt: true,
        propertyType: {
          select: PROPERTY_TYPE_SELECT,
        },
      },
    });
  }

  private async assertCanMutateProperty(params: {
    readonly tx: Prisma.TransactionClient;
    readonly property: Awaited<
      ReturnType<PropertiesService['lockAndFetchPropertyForMutation']>
    >;
    readonly actorUserId: string;
    readonly mode: 'OWNER' | 'INTERNAL_ASSISTED';
    readonly permissionCode: string;
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
  }): Promise<
    NonNullable<
      Awaited<ReturnType<PropertiesService['lockAndFetchPropertyForMutation']>>
    >
  > {
    if (params.mode === 'OWNER') {
      this.accessPolicy.assertCustomerOwnsActiveProperty(
        params.property,
        params.actorUserId,
      );
      if (!params.property) {
        throw new NotFoundException('Property not found.');
      }
      return params.property;
    }

    if (!params.property) {
      throw new NotFoundException('Property not found.');
    }
    if (!params.access) {
      throw new ForbiddenException(
        'Insufficient permissions for this operation.',
      );
    }

    const branch = await params.tx.branch.findUnique({
      where: { id: params.property.branchId },
      select: { id: true, isActive: true },
    });

    this.accessPolicy.assertInternalBranchPermission(
      params.access,
      params.permissionCode,
      params.property.branchId,
      branch,
    );
    return params.property;
  }
}
