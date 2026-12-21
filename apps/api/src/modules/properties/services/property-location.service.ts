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
  AccountStatus,
  PublicationStatus,
  PublicLocationPrecision,
  SecurityEventType,
  SecuritySeverity,
  TransactionStatus,
} from '../../../generated/prisma/enums.js';
import { GisService } from '../../../gis/gis.service.js';
import { DEFAULT_SRID } from '../../../gis/gis.types.js';
import { AuditService } from '../../audit/audit.service.js';
import type { RequestMeta } from '../../auth/auth.service.js';
import { AuthorizationService } from '../../authorization/authorization.service.js';
import type {
  ApproveExactLocationDisclosureDto,
  GrantExactLocationConsentDto,
  InternalPropertyLocationResponseDto,
  InternalUpsertPropertyLocationDto,
  OwnerPropertyLocationResponseDto,
  OwnerUpsertPropertyLocationDto,
  PublicPropertyLocationResponseDto,
  RevokeExactLocationDisclosureDto,
} from '../dto/property-location.dto.js';
import { PropertyLifecyclePolicy } from '../policies/property-lifecycle.policy.js';
import {
  buildPropertyTransitionResetData,
  finalizeMaterialEditTransitionSideEffects,
} from '../policies/property-mutation-effects.js';
import {
  LandMeasurementService,
  PropertyDecimal,
  type PropertyDecimalInstance,
} from './land-measurement.service.js';
import { NepalAdminCatalogService } from './nepal-admin-catalog.service.js';

export const NEPAL_LATITUDE_MIN = '26.0';
export const NEPAL_LATITUDE_MAX = '30.6';
export const NEPAL_LONGITUDE_MIN = '80.0';
export const NEPAL_LONGITUDE_MAX = '88.3';

export const EXACT_COORDINATE_DECIMAL_LIMIT = {
  maxPrecision: 10,
  maxScale: 7,
} as const;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ValidatedAdministrativeAddress {
  readonly provinceCode: string;
  readonly districtCode: string;
  readonly localLevelCode: string;
  readonly province: string;
  readonly district: string;
  readonly municipality: string;
  readonly wardNumber: number;
  readonly toleLocality: string;
  readonly landmark: string | null;
  readonly privateStreetNote: string | null;
}

export interface ValidatedNepalCoordinates {
  readonly latitude: string;
  readonly longitude: string;
  readonly latitudeDecimal: PropertyDecimalInstance;
  readonly longitudeDecimal: PropertyDecimalInstance;
  readonly srid: number;
}

export interface PropertyLocationEntity {
  readonly id: string;
  readonly ownerUserId: string;
  readonly branchId: string;
  readonly publicationStatus?: PublicationStatus;
  readonly transactionStatus: TransactionStatus;
  readonly expiryCycleSeq?: number;
  readonly hideExactPinPublicly: boolean;
  readonly version: number;
  readonly deletedAt: Date | null;
}

export interface PropertyAddressLocationEntity {
  readonly id: string;
  readonly propertyId: string;
  readonly province: string;
  readonly district: string;
  readonly municipality: string;
  readonly wardNumber: number;
  readonly toleLocality: string;
  readonly landmark: string | null;
  readonly privateStreetNote: string | null;
  readonly exactLatitude: { toString(): string } | string | null;
  readonly exactLongitude: { toString(): string } | string | null;
  readonly exactLocationDisclosureConsentAt: Date | null;
  readonly exactLocationDisclosureConsentByUserId: string | null;
  readonly exactLocationDisclosureApprovedAt: Date | null;
  readonly exactLocationDisclosureApprovedByUserId: string | null;
  readonly publicLatitude: { toString(): string } | string | null;
  readonly publicLongitude: { toString(): string } | string | null;
  readonly publicRadiusMeters: number | null;
  readonly publicPrecision: PublicLocationPrecision;
  readonly isAdministrativeReferencePin: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const PROPERTY_LOCATION_SELECT = {
  id: true,
  ownerUserId: true,
  branchId: true,
  publicationStatus: true,
  transactionStatus: true,
  expiryCycleSeq: true,
  hideExactPinPublicly: true,
  version: true,
  deletedAt: true,
} as const;

export const PROPERTY_ADDRESS_LOCATION_SELECT = {
  id: true,
  propertyId: true,
  province: true,
  district: true,
  municipality: true,
  wardNumber: true,
  toleLocality: true,
  landmark: true,
  privateStreetNote: true,
  exactLatitude: true,
  exactLongitude: true,
  exactLocationDisclosureConsentAt: true,
  exactLocationDisclosureConsentByUserId: true,
  exactLocationDisclosureApprovedAt: true,
  exactLocationDisclosureApprovedByUserId: true,
  publicLatitude: true,
  publicLongitude: true,
  publicRadiusMeters: true,
  publicPrecision: true,
  isAdministrativeReferencePin: true,
  createdAt: true,
  updatedAt: true,
} as const;

function decimalValueToString(
  value: { toString(): string } | string | null | undefined,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return typeof value === 'string' ? value : value.toString();
}

function decimalsEqual(
  left: { toString(): string } | string | null | undefined,
  right: { toString(): string } | string | null | undefined,
): boolean {
  const leftStr = decimalValueToString(left);
  const rightStr = decimalValueToString(right);
  if (leftStr === null || rightStr === null) {
    return leftStr === rightStr;
  }
  return new PropertyDecimal(leftStr).equals(new PropertyDecimal(rightStr));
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

function assertUuid(value: string, fieldName: string): void {
  if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
    throw new BadRequestException(`${fieldName} must be a valid UUID.`);
  }
}

/**
 * Pure explicit response mappers that strictly exclude Prisma entities,
 * PostGIS geometry blobs, and unauthorized exact/internal fields.
 */
export const PropertyLocationMapper = {
  toPublicLocationResponse(
    property: Pick<
      PropertyLocationEntity,
      'id' | 'hideExactPinPublicly' | 'deletedAt'
    >,
    address: PropertyAddressLocationEntity,
  ): PublicPropertyLocationResponseDto {
    // Public exact-pin disclosure is disabled by privacy policy.
    // Owner consent and administrator approval authorize internal disclosure only;
    // public responses always enforce NONE with null coordinates and hideExactPinPublicly = true.
    void property.hideExactPinPublicly;
    void property.deletedAt;

    return {
      propertyId: property.id,
      province: address.province,
      district: address.district,
      municipality: address.municipality,
      wardNumber: address.wardNumber,
      toleLocality: address.toleLocality,
      landmark: address.landmark,
      publicPrecision: PublicLocationPrecision.NONE,
      hideExactPinPublicly: true,
      isAdministrativeReferencePin: false,
      publicLatitude: null,
      publicLongitude: null,
      publicRadiusMeters: null,
    };
  },

  toOwnerLocationResponse(
    property: Pick<
      PropertyLocationEntity,
      'id' | 'hideExactPinPublicly' | 'version' | 'deletedAt'
    >,
    address: PropertyAddressLocationEntity,
  ): OwnerPropertyLocationResponseDto {
    const publicView = PropertyLocationMapper.toPublicLocationResponse(
      property,
      address,
    );
    const exactLat = decimalValueToString(address.exactLatitude);
    const exactLng = decimalValueToString(address.exactLongitude);
    const consentGranted =
      address.exactLocationDisclosureConsentAt !== null &&
      address.exactLocationDisclosureConsentByUserId !== null;
    const adminApproved =
      address.exactLocationDisclosureApprovedAt !== null &&
      address.exactLocationDisclosureApprovedByUserId !== null;

    return {
      propertyId: property.id,
      version: property.version,
      province: address.province,
      district: address.district,
      municipality: address.municipality,
      wardNumber: address.wardNumber,
      toleLocality: address.toleLocality,
      landmark: address.landmark,
      privateStreetNote: address.privateStreetNote,
      hasExactCoordinates: exactLat !== null && exactLng !== null,
      exactLatitude: exactLat,
      exactLongitude: exactLng,
      hideExactPinPublicly: property.hideExactPinPublicly,
      publicPrecision: publicView.publicPrecision,
      publicLatitude: publicView.publicLatitude,
      publicLongitude: publicView.publicLongitude,
      publicRadiusMeters: publicView.publicRadiusMeters,
      isAdministrativeReferencePin: publicView.isAdministrativeReferencePin,
      consentGranted,
      consentAt: address.exactLocationDisclosureConsentAt
        ? address.exactLocationDisclosureConsentAt.toISOString()
        : null,
      adminApproved,
      approvedAt: address.exactLocationDisclosureApprovedAt
        ? address.exactLocationDisclosureApprovedAt.toISOString()
        : null,
      createdAt: address.createdAt.toISOString(),
      updatedAt: address.updatedAt.toISOString(),
    };
  },

  toInternalLocationResponse(
    property: Pick<
      PropertyLocationEntity,
      'id' | 'ownerUserId' | 'branchId' | 'hideExactPinPublicly' | 'version'
    >,
    address: PropertyAddressLocationEntity,
  ): InternalPropertyLocationResponseDto {
    const exactLat = decimalValueToString(address.exactLatitude);
    const exactLng = decimalValueToString(address.exactLongitude);
    const hasStoredExactCoordinates = exactLat !== null && exactLng !== null;

    // Exact GPS coordinates remain confidential even from internal responses unless
    // active owner consent AND independent administrator approval are both present
    // under active INTERNAL_ONLY disclosure scope.
    const internalDisclosureAuthorized =
      hasStoredExactCoordinates &&
      property.hideExactPinPublicly === true &&
      address.exactLocationDisclosureConsentAt !== null &&
      address.exactLocationDisclosureConsentByUserId === property.ownerUserId &&
      address.exactLocationDisclosureApprovedAt !== null &&
      address.exactLocationDisclosureApprovedByUserId !== null;

    return {
      propertyId: property.id,
      branchId: property.branchId,
      version: property.version,
      province: address.province,
      district: address.district,
      municipality: address.municipality,
      wardNumber: address.wardNumber,
      toleLocality: address.toleLocality,
      landmark: address.landmark,
      privateStreetNote: address.privateStreetNote,
      hasExactCoordinates: hasStoredExactCoordinates,
      exactLatitude: internalDisclosureAuthorized ? exactLat : null,
      exactLongitude: internalDisclosureAuthorized ? exactLng : null,
      hideExactPinPublicly: true,
      publicPrecision: PublicLocationPrecision.NONE,
      publicLatitude: null,
      publicLongitude: null,
      publicRadiusMeters: null,
      isAdministrativeReferencePin: false,
      exactLocationDisclosureConsentAt: address.exactLocationDisclosureConsentAt
        ? address.exactLocationDisclosureConsentAt.toISOString()
        : null,
      exactLocationDisclosureConsentByUserId:
        address.exactLocationDisclosureConsentByUserId,
      exactLocationDisclosureApprovedAt:
        address.exactLocationDisclosureApprovedAt
          ? address.exactLocationDisclosureApprovedAt.toISOString()
          : null,
      exactLocationDisclosureApprovedByUserId:
        address.exactLocationDisclosureApprovedByUserId,
      createdAt: address.createdAt.toISOString(),
      updatedAt: address.updatedAt.toISOString(),
    };
  },
} as const;

@Injectable()
export class PropertyLocationService {
  private readonly latMin = new PropertyDecimal(NEPAL_LATITUDE_MIN);
  private readonly latMax = new PropertyDecimal(NEPAL_LATITUDE_MAX);
  private readonly lngMin = new PropertyDecimal(NEPAL_LONGITUDE_MIN);
  private readonly lngMax = new PropertyDecimal(NEPAL_LONGITUDE_MAX);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(GisService) private readonly gisService: GisService,
    @Inject(NepalAdminCatalogService)
    private readonly adminCatalog: NepalAdminCatalogService,
    @Inject(LandMeasurementService)
    private readonly landMeasurementService: LandMeasurementService,
    @Inject(AuthorizationService)
    private readonly authorizationService: AuthorizationService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(PropertyLifecyclePolicy)
    private readonly lifecyclePolicy: PropertyLifecyclePolicy,
  ) {}

  /**
   * Resolves canonical administrative names from catalog codes only and validates
   * parent-child membership and verified ward bounds.
   */
  validateAdministrativeAddressInput(input: {
    readonly provinceCode: string;
    readonly districtCode: string;
    readonly localLevelCode: string;
    readonly wardNumber: number;
    readonly toleLocality: string;
    readonly landmark?: string | null;
    readonly privateStreetNote?: string | null;
  }): ValidatedAdministrativeAddress {
    const province = this.adminCatalog.getProvinceByCode(
      typeof input.provinceCode === 'string' ? input.provinceCode.trim() : '',
    );
    if (!province) {
      throw new BadRequestException('Unknown Nepal province code.');
    }

    const district = this.adminCatalog.getDistrictByCode(
      typeof input.districtCode === 'string' ? input.districtCode.trim() : '',
    );
    if (!district) {
      throw new BadRequestException('Unknown Nepal district code.');
    }
    if (district.provinceCode !== province.code) {
      throw new BadRequestException(
        `District ${district.code} does not belong to province ${province.code}.`,
      );
    }

    const localLevel = this.adminCatalog.getLocalLevelByCode(
      typeof input.localLevelCode === 'string'
        ? input.localLevelCode.trim()
        : '',
    );
    if (!localLevel) {
      throw new BadRequestException('Unknown Nepal local level code.');
    }
    if (
      localLevel.districtCode !== district.code ||
      localLevel.provinceCode !== province.code
    ) {
      throw new BadRequestException(
        `Local level ${localLevel.code} does not belong to district ${district.code}.`,
      );
    }

    this.adminCatalog.assertValidWardNumber(localLevel.code, input.wardNumber);

    const toleLocality = normalizeRequiredText(
      input.toleLocality,
      'toleLocality',
      150,
    );
    const landmark = normalizeOptionalText(input.landmark, 'landmark', 200);
    const privateStreetNote = normalizeOptionalText(
      input.privateStreetNote,
      'privateStreetNote',
      250,
    );

    return {
      provinceCode: province.code,
      districtCode: district.code,
      localLevelCode: localLevel.code,
      province: province.nameEn,
      district: district.nameEn,
      municipality: localLevel.nameEn,
      wardNumber: input.wardNumber,
      toleLocality,
      landmark,
      privateStreetNote,
    };
  }

  /**
   * Validates Nepal WGS84 / SRID 4326 decimal-string coordinates without Number
   * conversion or silent rounding, enforcing 26.0..30.6 lat and 80.0..88.3 lng.
   */
  validateNepalCoordinatePairInput(
    exactLatitude: unknown,
    exactLongitude: unknown,
  ): ValidatedNepalCoordinates | null {
    const hasLat = exactLatitude !== undefined && exactLatitude !== null;
    const hasLng = exactLongitude !== undefined && exactLongitude !== null;

    if (!hasLat && !hasLng) {
      return null;
    }
    if (hasLat !== hasLng) {
      throw new BadRequestException(
        'exactLatitude and exactLongitude must both be provided together or both omitted.',
      );
    }

    // Always normalize to PostGIS WGS 84 SRID 4326.
    this.gisService.validateSrid(DEFAULT_SRID);

    const latDec = this.landMeasurementService.parseDecimalString(
      exactLatitude,
      'exactLatitude',
      EXACT_COORDINATE_DECIMAL_LIMIT,
    );
    const lngDec = this.landMeasurementService.parseDecimalString(
      exactLongitude,
      'exactLongitude',
      EXACT_COORDINATE_DECIMAL_LIMIT,
    );

    const latValid = latDec.gte(this.latMin) && latDec.lte(this.latMax);
    const lngValid = lngDec.gte(this.lngMin) && lngDec.lte(this.lngMax);

    if (!latValid || !lngValid) {
      const looksSwapped =
        latDec.gte(this.lngMin) &&
        latDec.lte(this.lngMax) &&
        lngDec.gte(this.latMin) &&
        lngDec.lte(this.latMax);

      if (looksSwapped) {
        throw new BadRequestException(
          'Exact coordinates appear to have latitude and longitude swapped; expected Nepal latitude 26.0 to 30.6 and longitude 80.0 to 88.3.',
        );
      }

      if (!latValid) {
        throw new BadRequestException(
          'exactLatitude must be within Nepal bounds (26.0 to 30.6).',
        );
      }

      throw new BadRequestException(
        'exactLongitude must be within Nepal bounds (80.0 to 88.3).',
      );
    }

    return {
      latitude: latDec.toString(),
      longitude: lngDec.toString(),
      latitudeDecimal: latDec,
      longitudeDecimal: lngDec,
      srid: DEFAULT_SRID,
    };
  }

  /**
   * Owner-initiated address and optional exact GPS upsert.
   * Requires authenticated property ownership; never accepts internal approval fields.
   */
  async upsertOwnerLocation(
    actorUserId: string,
    propertyId: string,
    dto: OwnerUpsertPropertyLocationDto,
    requestMeta?: RequestMeta,
    options?: { readonly notFoundOnNonOwner?: boolean },
  ): Promise<OwnerPropertyLocationResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');
    await this.assertActiveActorUser(actorUserId);

    const result = await this.upsertLocationInTransaction({
      actorUserId,
      propertyId,
      dto,
      mode: 'OWNER',
      notFoundOnNonOwner: options?.notFoundOnNonOwner,
      requestMeta,
    });

    return PropertyLocationMapper.toOwnerLocationResponse(
      result.property,
      result.address,
    );
  }

  /**
   * Internal staff/broker assisted address and optional exact GPS upsert.
   * Requires active branch-scoped property:create:on_behalf on property.branchId.
   */
  async upsertInternalAssistedLocation(
    actorUserId: string,
    propertyId: string,
    dto: InternalUpsertPropertyLocationDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyLocationResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const result = await this.upsertLocationInTransaction({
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

    return PropertyLocationMapper.toInternalLocationResponse(
      result.property,
      result.address,
    );
  }

  /**
   * Records explicit exact-location disclosure consent from the property owner.
   * Brokers and administrators cannot impersonate owner consent.
   */
  async grantExactLocationDisclosureConsent(
    actorUserId: string,
    propertyId: string,
    dto: GrantExactLocationConsentDto,
    requestMeta?: RequestMeta,
    options?: { readonly notFoundOnNonOwner?: boolean },
  ): Promise<OwnerPropertyLocationResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');
    await this.assertActiveActorUser(actorUserId);

    const expectedCoords = this.validateNepalCoordinatePairInput(
      dto.expectedExactLatitude,
      dto.expectedExactLongitude,
    );
    if (!expectedCoords) {
      throw new BadRequestException(
        'Expected exact coordinates are required to grant disclosure consent.',
      );
    }

    let securityViolation: {
      readonly userId: string;
      readonly description: string;
      readonly metadata: Prisma.InputJsonValue;
    } | null = null;

    let updatedResult: {
      property: PropertyLocationEntity;
      address: PropertyAddressLocationEntity;
    };

    try {
      updatedResult = await this.prisma.$transaction(async (tx) => {
        const { property, address } = await this.lockPropertyAndAddress(
          tx,
          propertyId,
        );

        if (property.ownerUserId !== actorUserId) {
          if (options?.notFoundOnNonOwner) {
            throw new NotFoundException('Property not found.');
          }
          securityViolation = {
            userId: actorUserId,
            description:
              'Non-owner attempted to grant owner exact-location disclosure consent.',
            metadata: {
              propertyId: property.id,
              branchId: property.branchId,
            },
          };
          throw new ForbiddenException(
            'Only the property owner may grant exact-location disclosure consent.',
          );
        }

        if (property.version !== dto.expectedVersion) {
          throw new ConflictException(
            `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
          );
        }

        if (!address) {
          throw new NotFoundException(
            'Property address must exist before granting location disclosure consent.',
          );
        }

        if (address.exactLatitude === null || address.exactLongitude === null) {
          throw new BadRequestException(
            'Exact GPS coordinates must be recorded before granting disclosure consent.',
          );
        }

        if (
          !decimalsEqual(address.exactLatitude, expectedCoords.latitude) ||
          !decimalsEqual(address.exactLongitude, expectedCoords.longitude)
        ) {
          throw new ConflictException(
            'Exact coordinates have changed; refresh before granting disclosure consent.',
          );
        }

        const hadPriorApproval =
          address.exactLocationDisclosureApprovedAt !== null ||
          address.exactLocationDisclosureApprovedByUserId !== null ||
          address.publicPrecision === PublicLocationPrecision.EXACT_OPTED_IN ||
          !property.hideExactPinPublicly;

        const consentTimestamp = new Date();

        const updatedAddress = await tx.propertyAddress.update({
          where: { id: address.id },
          data: {
            exactLocationDisclosureConsentAt: consentTimestamp,
            exactLocationDisclosureConsentByUserId: actorUserId,
            exactLocationDisclosureApprovedAt: null,
            exactLocationDisclosureApprovedByUserId: null,
            publicPrecision: PublicLocationPrecision.NONE,
            publicLatitude: null,
            publicLongitude: null,
            publicRadiusMeters: null,
            isAdministrativeReferencePin: false,
          },
          select: PROPERTY_ADDRESS_LOCATION_SELECT,
        });

        const updatedProperty = await tx.property.update({
          where: { id: property.id },
          data: {
            hideExactPinPublicly: true,
            version: { increment: 1 },
          },
          select: PROPERTY_LOCATION_SELECT,
        });

        await this.auditService.logAction(
          {
            actorUserId,
            action: 'PROPERTY_EXACT_LOCATION_CONSENT_GRANTED',
            targetType: 'PROPERTY_ADDRESS',
            targetId: updatedAddress.id,
            metadata: {
              propertyId: updatedProperty.id,
              branchId: updatedProperty.branchId,
              version: updatedProperty.version,
              priorApprovalCleared: hadPriorApproval,
              publicPrecision: updatedAddress.publicPrecision,
            },
            ipAddress: requestMeta?.ipAddress ?? null,
            userAgent: requestMeta?.userAgent ?? null,
          },
          tx,
        );

        return { property: updatedProperty, address: updatedAddress };
      });
    } catch (error) {
      if (securityViolation !== null) {
        const violation = securityViolation as {
          readonly userId: string;
          readonly description: string;
          readonly metadata: Prisma.InputJsonValue;
        };
        await this.auditService.logSecurityEvent({
          userId: violation.userId,
          eventType: SecurityEventType.PRIVILEGE_ESCALATION_ATTEMPT,
          severity: SecuritySeverity.HIGH,
          description: violation.description,
          metadata: violation.metadata,
          ipAddress: requestMeta?.ipAddress ?? null,
        });
      }
      throw error;
    }

    return PropertyLocationMapper.toOwnerLocationResponse(
      updatedResult.property,
      updatedResult.address,
    );
  }

  /**
   * Independent administrator approval for exact public location disclosure.
   * Requires branch-scoped `property:location:disclose_exact`, active owner consent,
   * matching current coordinates, and forbids owner self-approval.
   */
  async approveExactLocationDisclosure(
    actorUserId: string,
    propertyId: string,
    dto: ApproveExactLocationDisclosureDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyLocationResponseDto> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const expectedCoords = this.validateNepalCoordinatePairInput(
      dto.expectedExactLatitude,
      dto.expectedExactLongitude,
    );
    if (!expectedCoords) {
      throw new BadRequestException(
        'Expected exact coordinates are required for disclosure approval.',
      );
    }

    const approvalNote = normalizeOptionalText(
      dto.approvalNote,
      'approvalNote',
      250,
    );

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    let securityViolation: {
      readonly userId: string;
      readonly description: string;
      readonly metadata: Prisma.InputJsonValue;
    } | null = null;

    let updatedResult: {
      property: PropertyLocationEntity;
      address: PropertyAddressLocationEntity;
    };

    try {
      updatedResult = await this.prisma.$transaction(async (tx) => {
        const { property, address } = await this.lockPropertyAndAddress(
          tx,
          propertyId,
        );

        if (property.ownerUserId === actorUserId) {
          securityViolation = {
            userId: actorUserId,
            description:
              'Property owner attempted to self-approve public exact-location disclosure.',
            metadata: {
              propertyId: property.id,
              branchId: property.branchId,
            },
          };
          throw new ForbiddenException(
            'Property owner cannot approve their own exact-location disclosure.',
          );
        }

        if (
          !this.authorizationService.hasBranchScopedPermission(
            access,
            'property:location:disclose_exact',
            property.branchId,
          )
        ) {
          securityViolation = {
            userId: actorUserId,
            description:
              'Unauthorized user attempted branch-scoped exact-location disclosure approval.',
            metadata: {
              propertyId: property.id,
              branchId: property.branchId,
            },
          };
          throw new ForbiddenException(
            'Insufficient branch-scoped permission to approve exact-location disclosure.',
          );
        }

        // Enforce target branch existence and activity for both branch-scoped admins and global SUPER_ADMIN.
        await this.assertTargetBranchActive(tx, property.branchId);

        if (property.version !== dto.expectedVersion) {
          throw new ConflictException(
            `Property version conflict: expected ${dto.expectedVersion}, found ${property.version}.`,
          );
        }

        if (!address) {
          throw new NotFoundException(
            'Property address must exist before approving exact-location disclosure.',
          );
        }

        if (address.exactLatitude === null || address.exactLongitude === null) {
          throw new BadRequestException(
            'Exact GPS coordinates must exist before approving disclosure.',
          );
        }

        if (
          !decimalsEqual(address.exactLatitude, expectedCoords.latitude) ||
          !decimalsEqual(address.exactLongitude, expectedCoords.longitude)
        ) {
          throw new ConflictException(
            'Exact coordinates have changed; approval cannot apply to stale coordinates.',
          );
        }

        if (
          address.exactLocationDisclosureConsentAt === null ||
          address.exactLocationDisclosureConsentByUserId !==
            property.ownerUserId
        ) {
          throw new ConflictException(
            'Active current-owner consent is required before administrator disclosure approval.',
          );
        }

        const approvedAt = new Date();

        // Owner consent and administrator approval authorize internal disclosure only.
        // Public precision remains NONE with null public coordinates and hideExactPinPublicly = true.
        const updatedAddress = await tx.propertyAddress.update({
          where: { id: address.id },
          data: {
            exactLocationDisclosureApprovedAt: approvedAt,
            exactLocationDisclosureApprovedByUserId: actorUserId,
            publicPrecision: PublicLocationPrecision.NONE,
            publicLatitude: null,
            publicLongitude: null,
            publicRadiusMeters: null,
            isAdministrativeReferencePin: false,
          },
          select: PROPERTY_ADDRESS_LOCATION_SELECT,
        });

        const updatedProperty = await tx.property.update({
          where: { id: property.id },
          data: {
            hideExactPinPublicly: true,
            version: { increment: 1 },
          },
          select: PROPERTY_LOCATION_SELECT,
        });

        await this.auditService.logAction(
          {
            actorUserId,
            action: 'PROPERTY_EXACT_LOCATION_DISCLOSURE_APPROVED',
            targetType: 'PROPERTY_ADDRESS',
            targetId: updatedAddress.id,
            metadata: {
              propertyId: updatedProperty.id,
              branchId: updatedProperty.branchId,
              version: updatedProperty.version,
              disclosureScope: 'INTERNAL_ONLY',
              publicPrecision: updatedAddress.publicPrecision,
              hideExactPinPublicly: updatedProperty.hideExactPinPublicly,
              hasApprovalNote: approvalNote !== null,
            },
            ipAddress: requestMeta?.ipAddress ?? null,
            userAgent: requestMeta?.userAgent ?? null,
          },
          tx,
        );

        return { property: updatedProperty, address: updatedAddress };
      });
    } catch (error) {
      if (securityViolation !== null) {
        const violation = securityViolation as {
          readonly userId: string;
          readonly description: string;
          readonly metadata: Prisma.InputJsonValue;
        };
        await this.auditService.logSecurityEvent({
          userId: violation.userId,
          eventType: SecurityEventType.PRIVILEGE_ESCALATION_ATTEMPT,
          severity: SecuritySeverity.HIGH,
          description: violation.description,
          metadata: violation.metadata,
          ipAddress: requestMeta?.ipAddress ?? null,
        });
      }
      throw error;
    }

    return PropertyLocationMapper.toInternalLocationResponse(
      updatedResult.property,
      updatedResult.address,
    );
  }

  /**
   * Revokes exact-location disclosure consent and approval (owner or internal route).
   */
  async revokeExactLocationDisclosure(
    actorUserId: string,
    propertyId: string,
    dto: RevokeExactLocationDisclosureDto,
    requestMeta?: RequestMeta,
    options?: { readonly notFoundOnNonOwner?: boolean },
  ): Promise<OwnerPropertyLocationResponseDto> {
    const updatedResult = await this.revokeDisclosureInTransaction({
      actorUserId,
      propertyId,
      dto,
      mode: 'OWNER_OR_ADMIN',
      notFoundOnNonOwner: options?.notFoundOnNonOwner,
      requestMeta,
    });

    return PropertyLocationMapper.toOwnerLocationResponse(
      updatedResult.property,
      updatedResult.address,
    );
  }

  /**
   * Revokes exact-location disclosure as an authorized administrator and returns
   * the explicit InternalPropertyLocationResponseDto (with exact GPS nullified).
   */
  async revokeExactLocationDisclosureAsAdmin(
    actorUserId: string,
    propertyId: string,
    dto: RevokeExactLocationDisclosureDto,
    requestMeta?: RequestMeta,
  ): Promise<InternalPropertyLocationResponseDto> {
    const updatedResult = await this.revokeDisclosureInTransaction({
      actorUserId,
      propertyId,
      dto,
      mode: 'INTERNAL_ADMIN_ONLY',
      requestMeta,
    });

    return PropertyLocationMapper.toInternalLocationResponse(
      updatedResult.property,
      updatedResult.address,
    );
  }

  private async revokeDisclosureInTransaction(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly dto: RevokeExactLocationDisclosureDto;
    readonly mode: 'OWNER_OR_ADMIN' | 'INTERNAL_ADMIN_ONLY';
    readonly notFoundOnNonOwner?: boolean;
    readonly requestMeta?: RequestMeta;
  }): Promise<{
    property: PropertyLocationEntity;
    address: PropertyAddressLocationEntity;
  }> {
    assertUuid(params.actorUserId, 'actorUserId');
    assertUuid(params.propertyId, 'propertyId');

    const reason = normalizeOptionalText(params.dto.reason, 'reason', 250);
    const access = await this.authorizationService.getBranchScopedAssignments(
      params.actorUserId,
    );

    return this.prisma.$transaction(async (tx) => {
      const { property, address } = await this.lockPropertyAndAddress(
        tx,
        params.propertyId,
      );

      const isOwner = property.ownerUserId === params.actorUserId;
      let revokedByRole: 'OWNER' | 'INTERNAL_ADMIN' = 'INTERNAL_ADMIN';

      if (params.mode === 'INTERNAL_ADMIN_ONLY') {
        if (
          !this.authorizationService.hasBranchScopedPermission(
            access,
            'property:location:disclose_exact',
            property.branchId,
          )
        ) {
          throw new ForbiddenException(
            'Insufficient branch-scoped permission to revoke exact-location disclosure.',
          );
        }
        await this.assertTargetBranchActive(tx, property.branchId);
      } else if (isOwner) {
        await this.assertActiveActorUser(params.actorUserId, tx);
        revokedByRole = 'OWNER';
      } else {
        if (params.notFoundOnNonOwner) {
          throw new NotFoundException('Property not found.');
        }
        if (
          !this.authorizationService.hasBranchScopedPermission(
            access,
            'property:location:disclose_exact',
            property.branchId,
          )
        ) {
          throw new ForbiddenException(
            'Only the property owner or an authorized administrator may revoke disclosure authorization.',
          );
        }
        await this.assertTargetBranchActive(tx, property.branchId);
      }

      if (property.version !== params.dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      if (!address) {
        throw new NotFoundException(
          'Property address does not exist for this property.',
        );
      }

      const hadConsent = address.exactLocationDisclosureConsentAt !== null;
      const hadApproval = address.exactLocationDisclosureApprovedAt !== null;

      const updatedAddress = await tx.propertyAddress.update({
        where: { id: address.id },
        data: {
          exactLocationDisclosureConsentAt: null,
          exactLocationDisclosureConsentByUserId: null,
          exactLocationDisclosureApprovedAt: null,
          exactLocationDisclosureApprovedByUserId: null,
          publicPrecision: PublicLocationPrecision.NONE,
          publicLatitude: null,
          publicLongitude: null,
          publicRadiusMeters: null,
          isAdministrativeReferencePin: false,
        },
        select: PROPERTY_ADDRESS_LOCATION_SELECT,
      });

      const updatedProperty = await tx.property.update({
        where: { id: property.id },
        data: {
          hideExactPinPublicly: true,
          version: { increment: 1 },
        },
        select: PROPERTY_LOCATION_SELECT,
      });

      if (hadConsent) {
        await this.auditService.logAction(
          {
            actorUserId: params.actorUserId,
            action: 'PROPERTY_EXACT_LOCATION_CONSENT_INVALIDATED',
            targetType: 'PROPERTY_ADDRESS',
            targetId: updatedAddress.id,
            metadata: {
              propertyId: updatedProperty.id,
              branchId: updatedProperty.branchId,
              reason: reason ?? 'DISCLOSURE_REVOKED',
              revokedByRole,
            },
            ipAddress: params.requestMeta?.ipAddress ?? null,
            userAgent: params.requestMeta?.userAgent ?? null,
          },
          tx,
        );
      }

      if (hadApproval) {
        await this.auditService.logAction(
          {
            actorUserId: params.actorUserId,
            action: 'PROPERTY_EXACT_LOCATION_APPROVAL_INVALIDATED',
            targetType: 'PROPERTY_ADDRESS',
            targetId: updatedAddress.id,
            metadata: {
              propertyId: updatedProperty.id,
              branchId: updatedProperty.branchId,
              reason: reason ?? 'DISCLOSURE_REVOKED',
              revokedByRole,
            },
            ipAddress: params.requestMeta?.ipAddress ?? null,
            userAgent: params.requestMeta?.userAgent ?? null,
          },
          tx,
        );
      }

      return { property: updatedProperty, address: updatedAddress };
    });
  }

  /**
   * Owner-safe location retrieval (excludes internal approver userId and PostGIS geometry).
   */
  async getOwnerLocation(
    actorUserId: string,
    propertyId: string,
    options?: { readonly notFoundOnNonOwner?: boolean },
  ): Promise<OwnerPropertyLocationResponseDto | null> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');
    await this.assertActiveActorUser(actorUserId);

    const property = await this.prisma.property.findUnique({
      where: { id: propertyId },
      select: {
        ...PROPERTY_LOCATION_SELECT,
        address: { select: PROPERTY_ADDRESS_LOCATION_SELECT },
      },
    });

    if (!property || property.deletedAt !== null) {
      throw new NotFoundException('Property not found.');
    }
    if (property.ownerUserId !== actorUserId) {
      if (options?.notFoundOnNonOwner) {
        throw new NotFoundException('Property not found.');
      }
      throw new ForbiddenException(
        'Only the property owner may view owner-level location details.',
      );
    }
    if (!property.address) {
      return null;
    }

    return PropertyLocationMapper.toOwnerLocationResponse(
      property,
      property.address,
    );
  }

  /**
   * Branch-scoped internal location retrieval.
   * Rejects customers, expired internal roles, inactive target branches, and wrong-branch staff/admins.
   */
  async getInternalLocation(
    actorUserId: string,
    propertyId: string,
  ): Promise<InternalPropertyLocationResponseDto | null> {
    assertUuid(actorUserId, 'actorUserId');
    assertUuid(propertyId, 'propertyId');

    const access =
      await this.authorizationService.getBranchScopedAssignments(actorUserId);

    const property = await this.prisma.property.findUnique({
      where: { id: propertyId },
      select: {
        ...PROPERTY_LOCATION_SELECT,
        address: { select: PROPERTY_ADDRESS_LOCATION_SELECT },
      },
    });

    if (!property || property.deletedAt !== null) {
      throw new NotFoundException('Property not found.');
    }

    const canReadInternal =
      this.authorizationService.hasBranchScopedPermission(
        access,
        'property:read:internal',
        property.branchId,
      ) ||
      this.authorizationService.hasBranchScopedPermission(
        access,
        'property:location:disclose_exact',
        property.branchId,
      );

    if (!canReadInternal) {
      throw new ForbiddenException(
        'Insufficient branch-scoped permission to access internal property location.',
      );
    }

    await this.assertTargetBranchActive(this.prisma, property.branchId);

    if (!property.address) {
      return null;
    }

    return PropertyLocationMapper.toInternalLocationResponse(
      property,
      property.address,
    );
  }

  /**
   * Public-safe location mapping/retrieval. Never exposes exact coordinates
   * or private street notes unless both current owner consent and independent
   * admin approval are active with hideExactPinPublicly = false.
   */
  async getPublicLocation(
    propertyId: string,
  ): Promise<PublicPropertyLocationResponseDto | null> {
    assertUuid(propertyId, 'propertyId');

    const property = await this.prisma.property.findUnique({
      where: { id: propertyId },
      select: {
        ...PROPERTY_LOCATION_SELECT,
        address: { select: PROPERTY_ADDRESS_LOCATION_SELECT },
      },
    });

    if (!property || property.deletedAt !== null || !property.address) {
      return null;
    }

    return PropertyLocationMapper.toPublicLocationResponse(
      property,
      property.address,
    );
  }

  private async upsertLocationInTransaction(params: {
    readonly actorUserId: string;
    readonly propertyId: string;
    readonly dto: OwnerUpsertPropertyLocationDto;
    readonly mode: 'OWNER' | 'INTERNAL_ASSISTED';
    readonly notFoundOnNonOwner?: boolean;
    readonly access?: Awaited<
      ReturnType<AuthorizationService['getBranchScopedAssignments']>
    >;
    readonly internalAssistanceNote?: string | null;
    readonly requestMeta?: RequestMeta;
  }): Promise<{
    property: PropertyLocationEntity;
    address: PropertyAddressLocationEntity;
  }> {
    const validatedAddress = this.validateAdministrativeAddressInput(
      params.dto,
    );
    const validatedCoords = this.validateNepalCoordinatePairInput(
      params.dto.exactLatitude,
      params.dto.exactLongitude,
    );

    return this.prisma.$transaction(async (tx) => {
      const { property, address } = await this.lockPropertyAndAddress(
        tx,
        params.propertyId,
      );

      if (params.mode === 'OWNER') {
        if (property.ownerUserId !== params.actorUserId) {
          if (params.notFoundOnNonOwner) {
            throw new NotFoundException('Property not found.');
          }
          throw new ForbiddenException(
            'Only the property owner may update owner property location.',
          );
        }
      } else {
        const hasPerm =
          params.access !== undefined &&
          this.authorizationService.hasBranchScopedPermission(
            params.access,
            'property:create:on_behalf',
            property.branchId,
          );
        if (!hasPerm) {
          throw new ForbiddenException(
            'Insufficient branch-scoped permission to update property location on behalf of owner.',
          );
        }
        await this.assertTargetBranchActive(tx, property.branchId);
      }

      const fromPublicationStatus =
        property.publicationStatus ?? PublicationStatus.DRAFT;
      const fromTransactionStatus = property.transactionStatus;
      const editEffect = this.lifecyclePolicy.evaluateMaterialEditEffect({
        property: {
          ...property,
          publicationStatus: fromPublicationStatus,
        },
        isMaterialEdit: true,
      });

      if (property.version !== params.dto.expectedVersion) {
        throw new ConflictException(
          `Property version conflict: expected ${params.dto.expectedVersion}, found ${property.version}.`,
        );
      }

      const resetFields = buildPropertyTransitionResetData(editEffect);

      if (!address) {
        const createdAddress = await tx.propertyAddress.create({
          data: {
            propertyId: property.id,
            province: validatedAddress.province,
            district: validatedAddress.district,
            municipality: validatedAddress.municipality,
            wardNumber: validatedAddress.wardNumber,
            toleLocality: validatedAddress.toleLocality,
            landmark: validatedAddress.landmark,
            privateStreetNote: validatedAddress.privateStreetNote,
            exactLatitude: validatedCoords?.latitude ?? null,
            exactLongitude: validatedCoords?.longitude ?? null,
            publicPrecision: PublicLocationPrecision.NONE,
            publicLatitude: null,
            publicLongitude: null,
            publicRadiusMeters: null,
            isAdministrativeReferencePin: false,
          },
          select: PROPERTY_ADDRESS_LOCATION_SELECT,
        });

        const updatedProperty = await tx.property.update({
          where: { id: property.id },
          data: {
            hideExactPinPublicly: true,
            ...resetFields,
            version: { increment: 1 },
          },
          select: PROPERTY_LOCATION_SELECT,
        });

        await finalizeMaterialEditTransitionSideEffects({
          tx,
          effect: editEffect,
          propertyId: updatedProperty.id,
          actorUserId: params.actorUserId,
          fromPublicationStatus,
          fromTransactionStatus,
          expiryCycleSeq: property.expiryCycleSeq ?? 0,
          detail:
            editEffect === 'REAPPROVE_TO_DRAFT'
              ? 'Material location creation triggered reapproval to DRAFT'
              : 'Rejected listing location created and returned to DRAFT',
        });

        await this.auditService.logAction(
          {
            actorUserId: params.actorUserId,
            action: validatedCoords
              ? 'PROPERTY_EXACT_LOCATION_CREATED'
              : 'PROPERTY_ADDRESS_CREATED',
            targetType: 'PROPERTY_ADDRESS',
            targetId: createdAddress.id,
            metadata: {
              propertyId: updatedProperty.id,
              branchId: updatedProperty.branchId,
              version: updatedProperty.version,
              provinceCode: validatedAddress.provinceCode,
              districtCode: validatedAddress.districtCode,
              localLevelCode: validatedAddress.localLevelCode,
              wardNumber: validatedAddress.wardNumber,
              hasExactCoordinates: validatedCoords !== null,
              publicPrecision: createdAddress.publicPrecision,
              hideExactPinPublicly: updatedProperty.hideExactPinPublicly,
              transitionEffect: editEffect,
              actorMode: params.mode,
              hasAssistanceNote: Boolean(params.internalAssistanceNote),
            },
            ipAddress: params.requestMeta?.ipAddress ?? null,
            userAgent: params.requestMeta?.userAgent ?? null,
          },
          tx,
        );

        return { property: updatedProperty, address: createdAddress };
      }

      const nextLat = validatedCoords?.latitude ?? null;
      const nextLng = validatedCoords?.longitude ?? null;
      const coordinatesChanged =
        !decimalsEqual(address.exactLatitude, nextLat) ||
        !decimalsEqual(address.exactLongitude, nextLng);

      const hadConsent = address.exactLocationDisclosureConsentAt !== null;
      const hadApproval = address.exactLocationDisclosureApprovedAt !== null;

      const addressUpdateData: Prisma.PropertyAddressUncheckedUpdateInput = {
        province: validatedAddress.province,
        district: validatedAddress.district,
        municipality: validatedAddress.municipality,
        wardNumber: validatedAddress.wardNumber,
        toleLocality: validatedAddress.toleLocality,
        landmark: validatedAddress.landmark,
        privateStreetNote: validatedAddress.privateStreetNote,
      };

      let nextHideExactPinPublicly = property.hideExactPinPublicly;

      if (coordinatesChanged) {
        addressUpdateData.exactLatitude = nextLat;
        addressUpdateData.exactLongitude = nextLng;
        addressUpdateData.exactLocationDisclosureConsentAt = null;
        addressUpdateData.exactLocationDisclosureConsentByUserId = null;
        addressUpdateData.exactLocationDisclosureApprovedAt = null;
        addressUpdateData.exactLocationDisclosureApprovedByUserId = null;
        addressUpdateData.publicPrecision = PublicLocationPrecision.NONE;
        addressUpdateData.publicLatitude = null;
        addressUpdateData.publicLongitude = null;
        addressUpdateData.publicRadiusMeters = null;
        addressUpdateData.isAdministrativeReferencePin = false;
        nextHideExactPinPublicly = true;
      }

      const updatedAddress = await tx.propertyAddress.update({
        where: { id: address.id },
        data: addressUpdateData,
        select: PROPERTY_ADDRESS_LOCATION_SELECT,
      });

      const updatedProperty = await tx.property.update({
        where: { id: property.id },
        data: {
          hideExactPinPublicly: nextHideExactPinPublicly,
          ...resetFields,
          version: { increment: 1 },
        },
        select: PROPERTY_LOCATION_SELECT,
      });

      await finalizeMaterialEditTransitionSideEffects({
        tx,
        effect: editEffect,
        propertyId: updatedProperty.id,
        actorUserId: params.actorUserId,
        fromPublicationStatus,
        fromTransactionStatus,
        expiryCycleSeq: property.expiryCycleSeq ?? 0,
        detail:
          editEffect === 'REAPPROVE_TO_DRAFT'
            ? 'Material location update triggered reapproval to DRAFT'
            : 'Rejected listing location edited and returned to DRAFT',
      });

      await this.auditService.logAction(
        {
          actorUserId: params.actorUserId,
          action: coordinatesChanged
            ? 'PROPERTY_EXACT_LOCATION_CHANGED'
            : 'PROPERTY_ADDRESS_UPDATED',
          targetType: 'PROPERTY_ADDRESS',
          targetId: updatedAddress.id,
          metadata: {
            propertyId: updatedProperty.id,
            branchId: updatedProperty.branchId,
            version: updatedProperty.version,
            provinceCode: validatedAddress.provinceCode,
            districtCode: validatedAddress.districtCode,
            localLevelCode: validatedAddress.localLevelCode,
            wardNumber: validatedAddress.wardNumber,
            coordinatesChanged,
            hasExactCoordinates: nextLat !== null && nextLng !== null,
            consentInvalidated: coordinatesChanged && hadConsent,
            approvalInvalidated: coordinatesChanged && hadApproval,
            publicPrecision: updatedAddress.publicPrecision,
            hideExactPinPublicly: updatedProperty.hideExactPinPublicly,
            transitionEffect: editEffect,
            actorMode: params.mode,
          },
          ipAddress: params.requestMeta?.ipAddress ?? null,
          userAgent: params.requestMeta?.userAgent ?? null,
        },
        tx,
      );

      if (coordinatesChanged && hadConsent) {
        await this.auditService.logAction(
          {
            actorUserId: params.actorUserId,
            action: 'PROPERTY_EXACT_LOCATION_CONSENT_INVALIDATED',
            targetType: 'PROPERTY_ADDRESS',
            targetId: updatedAddress.id,
            metadata: {
              propertyId: updatedProperty.id,
              branchId: updatedProperty.branchId,
              reason: 'EXACT_COORDINATES_CHANGED',
            },
            ipAddress: params.requestMeta?.ipAddress ?? null,
            userAgent: params.requestMeta?.userAgent ?? null,
          },
          tx,
        );
      }

      if (coordinatesChanged && hadApproval) {
        await this.auditService.logAction(
          {
            actorUserId: params.actorUserId,
            action: 'PROPERTY_EXACT_LOCATION_APPROVAL_INVALIDATED',
            targetType: 'PROPERTY_ADDRESS',
            targetId: updatedAddress.id,
            metadata: {
              propertyId: updatedProperty.id,
              branchId: updatedProperty.branchId,
              reason: 'EXACT_COORDINATES_CHANGED',
            },
            ipAddress: params.requestMeta?.ipAddress ?? null,
            userAgent: params.requestMeta?.userAgent ?? null,
          },
          tx,
        );
      }

      return { property: updatedProperty, address: updatedAddress };
    });
  }

  /**
   * Acquires row-level locks strictly in parent-first canonical order:
   * 1) app.properties FOR UPDATE
   * 2) app.property_addresses FOR UPDATE
   */
  private async lockPropertyAndAddress(
    tx: Prisma.TransactionClient,
    propertyId: string,
  ): Promise<{
    property: PropertyLocationEntity;
    address: PropertyAddressLocationEntity | null;
  }> {
    await tx.$queryRaw`
      SELECT "id"
      FROM "app"."properties"
      WHERE "id" = ${propertyId}::uuid
      FOR UPDATE
    `;

    const property = await tx.property.findUnique({
      where: { id: propertyId },
      select: PROPERTY_LOCATION_SELECT,
    });

    if (!property || property.deletedAt !== null) {
      throw new NotFoundException('Property not found.');
    }

    await tx.$queryRaw`
      SELECT "id"
      FROM "app"."property_addresses"
      WHERE "property_id" = ${propertyId}::uuid
      FOR UPDATE
    `;

    const address = await tx.propertyAddress.findUnique({
      where: { propertyId },
      select: PROPERTY_ADDRESS_LOCATION_SELECT,
    });

    return { property, address };
  }

  private async assertTargetBranchActive(
    db: PrismaService | Prisma.TransactionClient,
    branchId: string,
  ): Promise<void> {
    const branch = await db.branch.findUnique({
      where: { id: branchId },
      select: {
        id: true,
        isActive: true,
      },
    });

    if (!branch) {
      throw new NotFoundException('Property target branch not found.');
    }

    if (!branch.isActive) {
      throw new ForbiddenException(
        'Property target branch is inactive and cannot receive location disclosure approval.',
      );
    }
  }

  private async assertActiveActorUser(
    actorUserId: string,
    client?: Prisma.TransactionClient,
  ): Promise<void> {
    const db = client ?? this.prisma;
    const user = await db.user.findUnique({
      where: { id: actorUserId },
      select: {
        id: true,
        status: true,
        deletedAt: true,
      },
    });

    if (
      !user ||
      user.deletedAt !== null ||
      user.status !== AccountStatus.ACTIVE
    ) {
      throw new ForbiddenException(
        'Actor account must be active to perform this property location operation.',
      );
    }
  }
}
