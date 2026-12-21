import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import argon2 from 'argon2';
import request from 'supertest';
import { type App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/database/prisma/prisma.service.js';
import {
  AccountMode,
  AccountStatus,
  DocumentVerificationStatus,
  FileScanStatus,
  ListingPurpose,
  MediaModerationStatus,
  MediaProcessingStatus,
  MeasurementSystem,
  PaymentFrequency,
  PriceUnit,
  PropertyCategory,
  PropertyDocumentType,
  PropertyMediaType,
  PublicLocationPrecision,
  PublicationStatus,
  RentalPeriod,
  ReviewDecision,
  TransactionStatus,
  UserCategory,
} from '../src/generated/prisma/enums.js';
import { S3ObjectStorageAdapter } from '../src/modules/properties/storage/s3-object-storage.adapter.js';
import { PUBLIC_CACHE_CONTROL_HEADER } from '../src/modules/properties/services/public-cache-invalidation.service.js';

const REQUIRED_DB = 'rishi_property_mig_test' as const;

describe('Stage 3.5 Public Land Marketplace, Search, Showcase, Detail & MapLibre GIS APIs (E2E)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const runSuffix = randomUUID().slice(0, 8);
  const tag = `S35_${runSuffix}`;
  const password = 'StrongStage35Password!';

  let hqBranchId: string;
  let adminUserId: string;
  let staffUserId: string;
  let ownerUserId: string;
  let ownerToken: string;

  let resLandTypeId: string;
  let agriLandTypeId: string;
  let commercialPlotTypeId: string;
  let apartmentTypeId: string;
  let inactiveTypeId: string;

  let amenityElectricityId: string;
  let amenityWaterId: string;
  let amenityRoadId: string;

  // Property fixtures across full 16+ state visibility matrix
  const ids: Record<string, string> = {};
  const codes: Record<string, string> = {};
  const slugs: Record<string, string> = {};
  const mediaIds: Record<string, string> = {};

  async function login(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  }

  async function createPropertyFixture(input: {
    key: string;
    propertyTypeId: string;
    purpose: ListingPurpose;
    title: string;
    titleNe?: string | null;
    description: string;
    descriptionNe?: string | null;
    askingPriceNpr: string;
    priceUnit: PriceUnit;
    isNegotiable?: boolean;
    canonicalAreaSqMeters: string;
    derivedAreaSqFeet: string;
    areaDisplaySummary: string;
    builtUpAreaSqFeet?: string | null;
    builtUpAreaSqMeters?: string | null;
    carpetAreaSqFeet?: string | null;
    bedrooms?: number | null;
    bathrooms?: number | null;
    floors?: number | null;
    roadWidthFeet?: string | null;
    facingDirection?: string | null;
    publicationStatus: PublicationStatus;
    transactionStatus: TransactionStatus;
    publishedAt?: Date | null;
    expiresAt?: Date | null;
    isFeatured?: boolean;
    featuredRank?: number | null;
    featuredUntil?: Date | null;
    allowPublicSoldShowcase?: boolean;
    soldAt?: Date | null;
    publicSoldMonth?: string | null;
    leasedAt?: Date | null;
    deleted?: boolean;
    address: {
      province: string;
      district: string;
      municipality: string;
      wardNumber: number;
      toleLocality: string;
      landmark?: string | null;
      privateStreetNote?: string | null;
      exactLat?: string | null;
      exactLng?: string | null;
      publicPrecision?: PublicLocationPrecision;
      isAdminRefPin?: boolean;
      publicLat?: string | null;
      publicLng?: string | null;
      publicRadiusMeters?: number | null;
    } | null;
    parcels?: Array<{
      label: string;
      system: MeasurementSystem;
      ropani?: number | null;
      aana?: string | null;
      paisa?: string | null;
      daam?: string | null;
      bigha?: number | null;
      kattha?: string | null;
      dhur?: string | null;
      entered?: string | null;
      sqFeet: string;
      sqMeters: string;
      kitta?: string | null;
      sheet?: string | null;
    }>;
    amenityIds?: string[];
    withApprovedMedia?: boolean;
  }): Promise<void> {
    const code = `RRJP-${tag}-${input.key.toUpperCase()}`.slice(0, 32);
    const slug =
      `${input.key.toLowerCase()}-${runSuffix}-${tag.toLowerCase()}`.slice(
        0,
        180,
      );

    // Create in DRAFT first to comply with all review FK + CHECK constraints
    const created = await prisma.property.create({
      data: {
        propertyCode: code,
        slug,
        ownerUserId,
        createdByUserId: ownerUserId,
        branchId: hqBranchId,
        propertyTypeId: input.propertyTypeId,
        title: input.title,
        titleNe: input.titleNe ?? null,
        description: input.description,
        descriptionNe: input.descriptionNe ?? null,
        purpose: input.purpose,
        askingPriceNpr: input.askingPriceNpr,
        priceUnit: input.priceUnit,
        isNegotiable: input.isNegotiable ?? true,
        ...(input.purpose === ListingPurpose.RENT ||
        input.purpose === ListingPurpose.LEASE
          ? {
              rentalPeriod: RentalPeriod.MONTHLY,
              paymentFrequency: PaymentFrequency.MONTHLY,
            }
          : {}),
        canonicalAreaSqMeters: input.canonicalAreaSqMeters,
        derivedAreaSqFeet: input.derivedAreaSqFeet,
        areaDisplaySummary: input.areaDisplaySummary,
        builtUpAreaSqFeet: input.builtUpAreaSqFeet ?? null,
        builtUpAreaSqMeters: input.builtUpAreaSqMeters ?? null,
        carpetAreaSqFeet: input.carpetAreaSqFeet ?? null,
        bedrooms: input.bedrooms ?? null,
        bathrooms: input.bathrooms ?? null,
        floors: input.floors ?? null,
        roadWidthFeet: input.roadWidthFeet ?? null,
        facingDirection: input.facingDirection ?? null,
        publicationStatus: PublicationStatus.DRAFT,
        transactionStatus: TransactionStatus.NONE,
        allowPublicSoldShowcase: input.allowPublicSoldShowcase ?? true,
        hideExactPinPublicly: true,
      },
      select: { id: true, propertyCode: true, slug: true },
    });

    ids[input.key] = created.id;
    codes[input.key] = created.propertyCode;
    slugs[input.key] = created.slug;

    if (input.address) {
      await prisma.propertyAddress.create({
        data: {
          propertyId: created.id,
          province: input.address.province,
          district: input.address.district,
          municipality: input.address.municipality,
          wardNumber: input.address.wardNumber,
          toleLocality: input.address.toleLocality,
          landmark: input.address.landmark ?? null,
          privateStreetNote: input.address.privateStreetNote ?? null,
          exactLatitude: input.address.exactLat ?? null,
          exactLongitude: input.address.exactLng ?? null,
          publicPrecision:
            input.address.publicPrecision ?? PublicLocationPrecision.NONE,
          isAdministrativeReferencePin: input.address.isAdminRefPin ?? false,
          publicLatitude: input.address.publicLat ?? null,
          publicLongitude: input.address.publicLng ?? null,
          publicRadiusMeters: input.address.publicRadiusMeters ?? null,
        },
      });
    }

    if (input.parcels && input.parcels.length > 0) {
      await prisma.landParcel.createMany({
        data: input.parcels.map((p, idx) => ({
          propertyId: created.id,
          parcelLabel: p.label,
          measurementSystem: p.system,
          ropani: p.ropani ?? null,
          aana: p.aana ?? null,
          paisa: p.paisa ?? null,
          daam: p.daam ?? null,
          bigha: p.bigha ?? null,
          kattha: p.kattha ?? null,
          dhur: p.dhur ?? null,
          enteredAreaValue: p.entered ?? null,
          derivedAreaSqFeet: p.sqFeet,
          canonicalAreaSqMeters: p.sqMeters,
          sheetNumber: p.sheet ?? null,
          kittaNumber: p.kitta ?? null,
          sortOrder: idx,
        })),
      });
    }

    if (input.amenityIds && input.amenityIds.length > 0) {
      await prisma.propertyAmenity.createMany({
        data: input.amenityIds.map((amenityId) => ({
          propertyId: created.id,
          amenityId,
        })),
      });
    }

    if (input.withApprovedMedia) {
      const m = await prisma.propertyMedia.create({
        data: {
          propertyId: created.id,
          uploadedByUserId: ownerUserId,
          mediaType: PropertyMediaType.IMAGE,
          cleanBucket: 'rrjp-public-media-clean',
          cleanObjectKey: `clean/stage35/${runSuffix}/${input.key}-cover.jpg`,
          cleanVersionId: null,
          mimeType: 'image/jpeg',
          fileSizeBytes: 1024,
          widthPx: 800,
          heightPx: 600,
          scanStatus: FileScanStatus.CLEAN,
          processingStatus: MediaProcessingStatus.PROCESSED,
          moderationStatus: MediaModerationStatus.APPROVED,
          moderatedByUserId: staffUserId,
          moderatedAt: new Date(),
          exifStripped: true,
          isCover: true,
          sortOrder: 0,
          altText: `${input.title} cover photo`,
        },
        select: { id: true },
      });
      mediaIds[input.key] = m.id;
    }

    const needsApprovedFields =
      input.publicationStatus === PublicationStatus.APPROVED ||
      input.publicationStatus === PublicationStatus.PUBLISHED ||
      input.publicationStatus === PublicationStatus.PAUSED;

    let approvedReviewId: string | null = null;
    if (
      needsApprovedFields ||
      input.transactionStatus === TransactionStatus.SOLD ||
      input.transactionStatus === TransactionStatus.LEASED ||
      input.publicationStatus === PublicationStatus.EXPIRED ||
      input.publicationStatus === PublicationStatus.WITHDRAWN
    ) {
      const rev = await prisma.propertyReview.create({
        data: {
          propertyId: created.id,
          cycleNumber: 1,
          assignedReviewerUserId: staffUserId,
          decidedByUserId: adminUserId,
          decision: ReviewDecision.APPROVED,
          decidedAt: new Date(Date.now() - 86_400_000),
        },
        select: { id: true },
      });
      approvedReviewId = needsApprovedFields ? rev.id : null;
    }

    const now = new Date();
    await prisma.property.update({
      where: { id: created.id },
      data: {
        publicationStatus: input.publicationStatus,
        transactionStatus: input.transactionStatus,
        ...(needsApprovedFields
          ? {
              approvedAt: new Date(now.getTime() - 7200_000),
              approvedByUserId: adminUserId,
              approvedReviewId,
            }
          : {}),
        ...(input.publicationStatus === PublicationStatus.PUBLISHED ||
        input.publicationStatus === PublicationStatus.PAUSED
          ? {
              publishedAt:
                input.publishedAt ?? new Date(now.getTime() - 3600_000),
              publishedByUserId: adminUserId,
              expiresAt:
                input.expiresAt ?? new Date(now.getTime() + 60 * 86_400_000),
              expiryCycleSeq: 1,
            }
          : {}),
        isFeatured: input.isFeatured ?? false,
        featuredRank: input.featuredRank ?? null,
        featuredUntil: input.featuredUntil ?? null,
        soldAt: input.soldAt ?? null,
        publicSoldMonth: input.publicSoldMonth ?? null,
        leasedAt: input.leasedAt ?? null,
        ...(input.deleted
          ? {
              deletedAt: now,
              deletedByUserId: ownerUserId,
              deletionReason: 'Test soft-delete cleanup case',
            }
          : {}),
      },
    });
  }

  beforeAll(async () => {
    const modFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(S3ObjectStorageAdapter)
      .useValue({
        createPresignedDownloadUrl: (params: {
          bucket: string;
          objectKey: string;
        }) =>
          Promise.resolve({
            url: `https://signed-local.invalid/${params.objectKey}`,
            expiresAt: new Date(Date.now() + 120_000).toISOString(),
          }),
      })
      .compile();

    app = modFixture.createNestApplication();
    configureApp(app);
    await app.init();

    prisma = app.get(PrismaService);
    const dbCheck = await prisma.$queryRaw<Array<{ db: string }>>`
      SELECT current_database() AS db
    `;
    if (dbCheck[0]?.db !== REQUIRED_DB) {
      await app.close();
      throw new Error(
        `ABORTING E2E TEST: expected "${REQUIRED_DB}", got "${String(dbCheck[0]?.db)}"`,
      );
    }

    const roleCheck = await prisma.$queryRaw<Array<{ current_user: string }>>`
      SELECT current_user::text AS current_user
    `;
    expect(roleCheck[0]?.current_user).toBe('rrjp_runtime');

    const hqBranch = await prisma.branch.findUniqueOrThrow({
      where: { code: 'PUNARBAS-HQ' },
      select: { id: true },
    });
    hqBranchId = hqBranch.id;

    const types = await prisma.propertyType.findMany({
      select: { id: true, code: true },
    });
    resLandTypeId = types.find((t) => t.code === 'RESIDENTIAL_LAND')!.id;
    agriLandTypeId = types.find((t) => t.code === 'AGRICULTURAL_LAND')!.id;
    commercialPlotTypeId = types.find((t) => t.code === 'COMMERCIAL_PLOT')!.id;
    apartmentTypeId = types.find((t) => t.code === 'RESIDENTIAL_FLAT')!.id;

    // Deactivated historical PropertyType (cleanup at end)
    const inactiveType = await prisma.propertyType.create({
      data: {
        code: `HIST_TYPE_${runSuffix}`,
        nameEn: 'Historical Orchard Plot',
        nameNe: 'पुरानो बगैंचा घडेरी',
        category: PropertyCategory.LAND,
        requiresLandMeasurement: true,
        requiresBuiltUpMeasurement: false,
        isActive: false,
        sortOrder: 999,
      },
      select: { id: true },
    });
    inactiveTypeId = inactiveType.id;

    const amenities = await prisma.amenity.findMany({
      select: { id: true, code: true },
    });
    amenityElectricityId = amenities.find(
      (a) => a.code === 'ELECTRICITY_SUPPLY',
    )!.id;
    amenityWaterId = amenities.find((a) => a.code === 'DRINKING_WATER')!.id;
    amenityRoadId = amenities.find((a) => a.code === 'PITCHED_ROAD_ACCESS')!.id;

    const pwHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
    const [adminRole, staffRole] = await Promise.all([
      prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN' } }),
      prisma.role.findUniqueOrThrow({ where: { code: 'STAFF' } }),
    ]);

    const adminUser = await prisma.user.create({
      data: {
        email: `s35-admin-${runSuffix}@example.com`,
        passwordHash: pwHash,
        userCategory: UserCategory.INTERNAL,
        status: AccountStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        profile: { create: { fullName: 'Stage 35 Admin' } },
      },
      select: { id: true },
    });
    adminUserId = adminUser.id;
    await prisma.userRole.create({
      data: { userId: adminUserId, roleId: adminRole.id, branchId: hqBranchId },
    });

    const staffUser = await prisma.user.create({
      data: {
        email: `s35-staff-${runSuffix}@example.com`,
        passwordHash: pwHash,
        userCategory: UserCategory.INTERNAL,
        status: AccountStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        profile: { create: { fullName: 'Stage 35 Staff' } },
      },
      select: { id: true },
    });
    staffUserId = staffUser.id;
    await prisma.userRole.create({
      data: { userId: staffUserId, roleId: staffRole.id, branchId: hqBranchId },
    });

    const ownerUser = await prisma.user.create({
      data: {
        email: `s35-owner-${runSuffix}@example.com`,
        phoneE164: `+977980${String(Math.floor(1_000_000 + Math.random() * 8_999_999))}`,
        passwordHash: pwHash,
        userCategory: UserCategory.CUSTOMER,
        status: AccountStatus.ACTIVE,
        emailVerifiedAt: new Date(),
        phoneVerifiedAt: new Date(),
        profile: {
          create: {
            fullName: 'Sita Confidential Owner',
            activeMode: AccountMode.SELLER,
          },
        },
      },
      select: { id: true },
    });
    ownerUserId = ownerUser.id;
    ownerToken = await login(`s35-owner-${runSuffix}@example.com`);

    const tBase = new Date('2026-12-20T10:00:00.000Z').getTime();

    // 1. Active Residential Land in Punarbas (unmapped exact GPS kept secret; has secret Kitta/Sheet & privateStreetNote)
    await createPropertyFixture({
      key: 'landPunarbas',
      propertyTypeId: resLandTypeId,
      purpose: ListingPurpose.SALE,
      title: `Residential Plot Near Punarbas Market ${tag}`,
      titleNe: `पुनर्वास बजार नजिकको घडेरी ${tag}`,
      description: 'South facing residential land near Tribhuvanbasti road.',
      descriptionNe: 'दक्षिण मोहडाको आवासीय जग्गा।',
      askingPriceNpr: '1600000.00',
      priceUnit: PriceUnit.PER_AANA,
      canonicalAreaSqMeters: '127.184262',
      derivedAreaSqFeet: '1369.0000',
      areaDisplaySummary: '0-4.00-0.00-0.00 (R-A-P-D) · 127.184262 sq m',
      roadWidthFeet: '20.00',
      facingDirection: 'South',
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.AVAILABLE,
      publishedAt: new Date(tBase - 10_000),
      isFeatured: true,
      featuredRank: 1,
      featuredUntil: new Date(Date.now() + 86_400_000),
      withApprovedMedia: true,
      amenityIds: [amenityElectricityId, amenityRoadId],
      address: {
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        municipality: 'Punarbas Municipality',
        wardNumber: 6,
        toleLocality: 'Tribhuvanbasti',
        landmark: 'Near Bus Park',
        privateStreetNote: 'SECRET-STREET-NOTE-DO-NOT-LEAK',
        exactLat: '28.5321456',
        exactLng: '80.1456789',
        publicPrecision: PublicLocationPrecision.NONE,
      },
      parcels: [
        {
          label: 'Main Plot',
          system: MeasurementSystem.ROPANI_SYSTEM,
          ropani: 0,
          aana: '4.00',
          paisa: '0.00',
          daam: '0.00',
          sqFeet: '1369.0000',
          sqMeters: '127.184262',
          kitta: 'SECRET-KITTA-9911',
          sheet: 'SECRET-SHEET-22',
        },
      ],
    });

    // Attach extra disallowed media items + private document onto landPunarbas
    const badPending = await prisma.propertyMedia.create({
      data: {
        propertyId: ids.landPunarbas,
        uploadedByUserId: ownerUserId,
        mediaType: PropertyMediaType.IMAGE,
        stagingBucket: 'rrjp-staging',
        stagingObjectKey: `staging/stage35/${runSuffix}/pending.jpg`,
        mimeType: 'image/jpeg',
        fileSizeBytes: 512,
        scanStatus: FileScanStatus.PENDING,
        processingStatus: MediaProcessingStatus.PENDING,
        moderationStatus: MediaModerationStatus.PENDING,
        exifStripped: false,
        sortOrder: 1,
      },
      select: { id: true },
    });
    mediaIds.landPending = badPending.id;

    const badRejected = await prisma.propertyMedia.create({
      data: {
        propertyId: ids.landPunarbas,
        uploadedByUserId: ownerUserId,
        mediaType: PropertyMediaType.IMAGE,
        sanitizedBucket: 'rrjp-staging',
        sanitizedObjectKey: `sanitized/stage35/${runSuffix}/rejected.jpg`,
        mimeType: 'image/jpeg',
        fileSizeBytes: 512,
        scanStatus: FileScanStatus.CLEAN,
        processingStatus: MediaProcessingStatus.PROCESSED,
        moderationStatus: MediaModerationStatus.REJECTED,
        moderatedByUserId: staffUserId,
        moderatedAt: new Date(),
        exifStripped: true,
        sortOrder: 2,
      },
      select: { id: true },
    });
    mediaIds.landRejected = badRejected.id;

    await prisma.propertyDocument.create({
      data: {
        propertyId: ids.landPunarbas,
        uploadedByUserId: ownerUserId,
        documentType: PropertyDocumentType.LALPURJA,
        title: 'SECRET_LALPURJA_PDF',
        documentNumber: 'DOC-SECRET-777',
        storageBucket: 'rrjp-private-evidence',
        objectKey: `private/${runSuffix}/lalpurja.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 2048,
        scanStatus: FileScanStatus.CLEAN,
        cdrApplied: true,
        verificationStatus: DocumentVerificationStatus.VERIFIED,
        verifiedByUserId: staffUserId,
        verifiedAt: new Date(),
      },
    });

    // 2. Active Terai Agricultural Land (IN_NEGOTIATION, WITH mapped municipality pin INSIDE Kanchanpur bbox)
    await createPropertyFixture({
      key: 'landTeraiMappedIn',
      propertyTypeId: agriLandTypeId,
      purpose: ListingPurpose.SALE,
      title: `Fertile Terai Farmland Parcel ${tag}`,
      description:
        'Terai Bigha farmland inside bbox with approved municipality ref pin.',
      askingPriceNpr: '2400000.00',
      priceUnit: PriceUnit.PER_KATTHA,
      canonicalAreaSqMeters: '846.578952',
      derivedAreaSqFeet: '9112.5000',
      areaDisplaySummary: '0-2.50-0.00 (B-K-D) · 846.578952 sq m',
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.IN_NEGOTIATION,
      publishedAt: new Date(tBase - 20_000),
      isFeatured: true,
      featuredRank: null,
      withApprovedMedia: true,
      amenityIds: [amenityElectricityId, amenityWaterId, amenityRoadId],
      address: {
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        municipality: 'Bhimdatta',
        wardNumber: 4,
        toleLocality: 'Mahendranagar Bazaar',
        publicPrecision: PublicLocationPrecision.MUNICIPALITY_APPROXIMATE,
        isAdminRefPin: true,
        publicLat: '28.9650000',
        publicLng: '80.1750000',
        publicRadiusMeters: 600,
      },
    });

    // 3. Active Commercial Plot (UNDER_OFFER, mapped pin in Kathmandu OUTSIDE Kanchanpur bbox)
    await createPropertyFixture({
      key: 'landKathmanduMappedOut',
      propertyTypeId: commercialPlotTypeId,
      purpose: ListingPurpose.SALE,
      title: `Kathmandu Ringroad Commercial Plot ${tag}`,
      description: 'High-visibility commercial land plot in Kathmandu.',
      askingPriceNpr: '85000000.00',
      priceUnit: PriceUnit.TOTAL,
      canonicalAreaSqMeters: '1017.474094',
      derivedAreaSqFeet: '10952.0000',
      areaDisplaySummary: '2-0.00-0.00-0.00 (R-A-P-D) · 1017.474094 sq m',
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.UNDER_OFFER,
      publishedAt: new Date(tBase - 30_000),
      isFeatured: true,
      featuredRank: 2,
      featuredUntil: new Date(Date.now() - 60_000), // EXPIRED featuredUntil -> still searchable, NOT in /featured!
      withApprovedMedia: true,
      amenityIds: [amenityWaterId],
      address: {
        province: 'Bagmati Province',
        district: 'Kathmandu',
        municipality: 'Kathmandu',
        wardNumber: 10,
        toleLocality: 'Baneshwor',
        publicPrecision: PublicLocationPrecision.MUNICIPALITY_APPROXIMATE,
        isAdminRefPin: true,
        publicLat: '27.6915000',
        publicLng: '85.3420000',
        publicRadiusMeters: 500,
      },
    });

    // 4. Active Residential Flat (RENT, built-up area)
    await createPropertyFixture({
      key: 'flatRent',
      propertyTypeId: apartmentTypeId,
      purpose: ListingPurpose.RENT,
      title: `Furnished 3BHK Flat ${tag}`,
      description: 'Bright modern apartment for rent.',
      askingPriceNpr: '45000.00',
      priceUnit: PriceUnit.PER_MONTH,
      canonicalAreaSqMeters: '0.000000',
      derivedAreaSqFeet: '0.0000',
      areaDisplaySummary: '1450.0000 sq ft',
      builtUpAreaSqFeet: '1450.0000',
      builtUpAreaSqMeters: '134.709408',
      carpetAreaSqFeet: '1250.0000',
      bedrooms: 3,
      bathrooms: 2,
      floors: 1,
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.AVAILABLE,
      publishedAt: new Date(tBase - 40_000),
      withApprovedMedia: true,
      address: {
        province: 'Bagmati Province',
        district: 'Kathmandu',
        municipality: 'Lalitpur',
        wardNumber: 3,
        toleLocality: 'Jhamsikhel',
      },
    });

    // 5. Historical published listing using deactivated PropertyType
    await createPropertyFixture({
      key: 'historicalTypeListing',
      propertyTypeId: inactiveTypeId,
      purpose: ListingPurpose.SALE,
      title: `Historical Deactivated Type Plot ${tag}`,
      description:
        'Published listing whose PropertyType was later deactivated.',
      askingPriceNpr: '900000.00',
      priceUnit: PriceUnit.PER_AANA,
      canonicalAreaSqMeters: '254.368524',
      derivedAreaSqFeet: '2738.0000',
      areaDisplaySummary: '0-8.00-0.00-0.00 (R-A-P-D)',
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.AVAILABLE,
      publishedAt: new Date(tBase - 50_000),
      withApprovedMedia: true,
      address: {
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        municipality: 'Punarbas',
        wardNumber: 2,
        toleLocality: 'Parasan',
      },
    });

    // 6. Eligible SOLD Showcase property (Kathmandu month boundary: 2026-11-30T19:00:00Z = 2026-12-01 00:45 NPT -> '2026-12')
    await createPropertyFixture({
      key: 'soldShowcaseOptIn',
      propertyTypeId: resLandTypeId,
      purpose: ListingPurpose.SALE,
      title: `Sold Punarbas Showcase Land ${tag}`,
      description: 'Successfully sold prime plot in Punarbas.',
      askingPriceNpr: '5555555.00', // MUST NEVER APPEAR in SoldShowcase DTO!
      priceUnit: PriceUnit.TOTAL,
      canonicalAreaSqMeters: '508.737047',
      derivedAreaSqFeet: '5476.0000',
      areaDisplaySummary: '1-0.00-0.00-0.00 (R-A-P-D)',
      publicationStatus: PublicationStatus.PUBLISHED,
      transactionStatus: TransactionStatus.SOLD,
      allowPublicSoldShowcase: true,
      soldAt: new Date('2026-11-30T19:00:00.000Z'),
      publicSoldMonth: '2026-12',
      withApprovedMedia: true,
      address: {
        province: 'Sudurpashchim Province',
        district: 'Kanchanpur',
        municipality: 'Punarbas Municipality',
        wardNumber: 6,
        toleLocality: 'Tribhuvanbasti',
        exactLat: '28.5400000',
        exactLng: '80.1500000',
        publicPrecision: PublicLocationPrecision.NONE,
      },
      parcels: [
        {
          label: 'Sold Plot',
          system: MeasurementSystem.ROPANI_SYSTEM,
          ropani: 1,
          aana: '0.00',
          paisa: '0.00',
          daam: '0.00',
          sqFeet: '5476.0000',
          sqMeters: '508.737047',
          kitta: 'SOLD-KITTA-HIDDEN',
          sheet: 'SOLD-SHEET-HIDDEN',
        },
      ],
    });

    // 7. Ineligible states (MUST NEVER appear in public discovery/detail/media)
    const hiddenCases: Array<{
      key: string;
      pub: PublicationStatus;
      tx: TransactionStatus;
      purpose?: ListingPurpose;
      optOut?: boolean;
      soldAt?: Date;
      soldMonth?: string;
      leasedAt?: Date;
      deleted?: boolean;
    }> = [
      {
        key: 'draftProp',
        pub: PublicationStatus.DRAFT,
        tx: TransactionStatus.NONE,
      },
      {
        key: 'submittedProp',
        pub: PublicationStatus.SUBMITTED,
        tx: TransactionStatus.NONE,
      },
      {
        key: 'reviewProp',
        pub: PublicationStatus.UNDER_REVIEW,
        tx: TransactionStatus.NONE,
      },
      {
        key: 'rejectedProp',
        pub: PublicationStatus.REJECTED,
        tx: TransactionStatus.NONE,
      },
      {
        key: 'approvedProp',
        pub: PublicationStatus.APPROVED,
        tx: TransactionStatus.AVAILABLE,
      },
      {
        key: 'pausedProp',
        pub: PublicationStatus.PAUSED,
        tx: TransactionStatus.AVAILABLE,
      },
      {
        key: 'withdrawnProp',
        pub: PublicationStatus.WITHDRAWN,
        tx: TransactionStatus.OFF_MARKET,
      },
      {
        key: 'expiredProp',
        pub: PublicationStatus.EXPIRED,
        tx: TransactionStatus.OFF_MARKET,
      },
      {
        key: 'soldOptOut',
        pub: PublicationStatus.WITHDRAWN,
        tx: TransactionStatus.SOLD,
        optOut: true,
        soldAt: new Date('2026-12-10T10:00:00.000Z'),
        soldMonth: '2026-12',
      },
      {
        key: 'leasedProp',
        pub: PublicationStatus.WITHDRAWN,
        tx: TransactionStatus.LEASED,
        purpose: ListingPurpose.RENT,
        leasedAt: new Date('2026-12-12T10:00:00.000Z'),
      },
      {
        key: 'deletedProp',
        pub: PublicationStatus.DRAFT,
        tx: TransactionStatus.NONE,
        deleted: true,
      },
    ];

    for (const item of hiddenCases) {
      await createPropertyFixture({
        key: item.key,
        propertyTypeId: resLandTypeId,
        purpose: item.purpose ?? ListingPurpose.SALE,
        title: `Hidden ${item.key} ${tag}`,
        description: `Should never leak publicly ${tag}`,
        askingPriceNpr: '1200000.00',
        priceUnit:
          item.purpose === ListingPurpose.RENT
            ? PriceUnit.PER_MONTH
            : PriceUnit.TOTAL,
        canonicalAreaSqMeters: '200.000000',
        derivedAreaSqFeet: '2152.7821',
        areaDisplaySummary: '200 sq m',
        publicationStatus: item.pub,
        transactionStatus: item.tx,
        allowPublicSoldShowcase: item.optOut ? false : true,
        soldAt: item.soldAt ?? null,
        publicSoldMonth: item.soldMonth ?? null,
        leasedAt: item.leasedAt ?? null,
        deleted: item.deleted ?? false,
        withApprovedMedia: true,
        address: {
          province: 'Sudurpashchim Province',
          district: 'Kanchanpur',
          municipality: 'Punarbas',
          wardNumber: 6,
          toleLocality: 'Hidden Locality',
        },
      });
    }
  }, 60_000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('1. serves public PropertyType & Amenity catalogs without auth while retaining historical active listings for deactivated types', async () => {
    const typesRes = await request(app.getHttpServer())
      .get('/api/v1/property-types')
      .expect(200);
    expect(typesRes.headers['cache-control']).toBe(PUBLIC_CACHE_CONTROL_HEADER);
    const typeItems = (
      typesRes.body as { items: Array<{ id: string; code: string }> }
    ).items;
    expect(typeItems.some((t) => t.code === 'RESIDENTIAL_LAND')).toBe(true);
    expect(typeItems.some((t) => t.id === inactiveTypeId)).toBe(false);

    const amenitiesRes = await request(app.getHttpServer())
      .get('/api/v1/amenities')
      .expect(200);
    const amenityItems = (
      amenitiesRes.body as { items: Array<{ code: string }> }
    ).items;
    expect(amenityItems.some((a) => a.code === 'ELECTRICITY_SUPPLY')).toBe(
      true,
    );

    // Historical published listing using deactivated type MUST remain publicly discoverable!
    const searchRes = await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ q: tag, limit: 50 })
      .expect(200);
    const searchCodes = (
      searchRes.body as { items: Array<{ propertyCode: string }> }
    ).items.map((x) => x.propertyCode);
    expect(searchCodes).toContain(codes.historicalTypeListing);
  });

  it('2. enforces identical public visibility across search, map, featured, showcase, detail, and public media', async () => {
    const activeExpected = new Set([
      codes.landPunarbas,
      codes.landTeraiMappedIn,
      codes.landKathmanduMappedOut,
      codes.flatRent,
      codes.historicalTypeListing,
    ]);
    const neverPublicKeys = [
      'draftProp',
      'submittedProp',
      'reviewProp',
      'rejectedProp',
      'approvedProp',
      'pausedProp',
      'withdrawnProp',
      'expiredProp',
      'soldOptOut',
      'leasedProp',
      'deletedProp',
    ];

    // Search
    const searchRes = await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ q: tag, limit: 50 })
      .expect(200);
    const foundCodes = (
      searchRes.body as { items: Array<{ propertyCode: string }> }
    ).items.map((x) => x.propertyCode);
    for (const c of activeExpected) {
      expect(foundCodes).toContain(c);
    }
    expect(foundCodes).not.toContain(codes.soldShowcaseOptIn);
    for (const k of neverPublicKeys) {
      expect(foundCodes).not.toContain(codes[k]);
    }

    // Detail & Public Media across hidden and visible states
    for (const k of neverPublicKeys) {
      await request(app.getHttpServer())
        .get(`/api/v1/properties/${slugs[k]}`)
        .expect(404);
      await request(app.getHttpServer())
        .get(`/api/v1/public/properties/${ids[k]}/media/${mediaIds[k]}/access`)
        .expect(404);
    }

    // Active media gates: approved=200, pending/rejected=404
    const mediaOk = await request(app.getHttpServer())
      .get(
        `/api/v1/public/properties/${ids.landPunarbas}/media/${mediaIds.landPunarbas}/access`,
      )
      .expect(200);
    expect(mediaOk.headers['cache-control']).toBe(PUBLIC_CACHE_CONTROL_HEADER);
    await request(app.getHttpServer())
      .get(
        `/api/v1/public/properties/${ids.landPunarbas}/media/${mediaIds.landPending}/access`,
      )
      .expect(404);
    await request(app.getHttpServer())
      .get(
        `/api/v1/public/properties/${ids.landPunarbas}/media/${mediaIds.landRejected}/access`,
      )
      .expect(404);
  });

  it('3. supports land-first filters, Hill/Terai decimal areas, priceUnit rules, admin catalog & ward validation, ANY/ALL amenities, bilingual search, sorting & keyset cursors', async () => {
    // Hill unit area filter: 4 Aana exact decimal boundary
    const aanaRes = await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({
        q: tag,
        category: 'LAND',
        minLandArea: '4',
        maxLandArea: '4',
        landAreaUnit: 'AANA',
      })
      .expect(200);
    const aanaItems = (
      aanaRes.body as { items: Array<{ propertyCode: string }> }
    ).items;
    expect(aanaItems.map((i) => i.propertyCode)).toEqual([codes.landPunarbas]);

    // Terai unit filter: >= 2 Kattha matches Terai plot & 2 Ropani plot
    const katthaRes = await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({
        q: tag,
        category: 'LAND',
        minLandArea: '2.5',
        landAreaUnit: 'KATTHA',
      })
      .expect(200);
    const katthaCodes = (
      katthaRes.body as { items: Array<{ propertyCode: string }> }
    ).items.map((i) => i.propertyCode);
    expect(katthaCodes).toContain(codes.landTeraiMappedIn);
    expect(katthaCodes).not.toContain(codes.landPunarbas);

    // Reject missing priceUnit for price range & incompatible priceUnit/sort combos
    await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ minPriceNpr: '1000000' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ purpose: 'SALE', priceUnit: 'PER_MONTH' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ sort: 'price_asc' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ category: 'LAND', sort: 'built_up_area_desc' })
      .expect(400);

    // Valid price_asc + PER_AANA sort & Nepal Nepali search
    const priceSorted = await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ q: tag, priceUnit: 'PER_AANA', sort: 'price_asc' })
      .expect(200);
    expect(
      (
        priceSorted.body as { items: Array<{ propertyCode: string }> }
      ).items.map((x) => x.propertyCode),
    ).toEqual([codes.historicalTypeListing, codes.landPunarbas]);

    // Nepali text search & ward validation
    const neRes = await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({
        q: 'पुनर्वास',
        municipality: 'Punarbas Municipality',
        wardNumber: '6',
      })
      .expect(200);
    expect(
      (neRes.body as { items: Array<{ propertyCode: string }> }).items.some(
        (x) => x.propertyCode === codes.landPunarbas,
      ),
    ).toBe(true);

    // Ward exceeding municipality wardCount -> 400
    await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({
        district: 'Kanchanpur',
        municipality: 'Punarbas Municipality',
        wardNumber: '35',
      })
      .expect(400);

    // Amenities ALL vs ANY
    const allRes = await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({
        q: tag,
        amenityIds: `${amenityElectricityId},${amenityWaterId},${amenityRoadId}`,
        amenityMatch: 'ALL',
      })
      .expect(200);
    expect(
      (allRes.body as { items: Array<{ propertyCode: string }> }).items.map(
        (x) => x.propertyCode,
      ),
    ).toEqual([codes.landTeraiMappedIn]);

    // Cursor pagination stability & filter mismatch rejection
    const page1 = await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ q: tag, category: 'LAND', sort: 'land_area_asc', limit: '2' })
      .expect(200);
    const p1 = page1.body as {
      items: Array<{ propertyCode: string }>;
      pageInfo: { hasMore: boolean; nextCursor: string | null };
    };
    expect(p1.items).toHaveLength(2);
    expect(p1.pageInfo.hasMore).toBe(true);
    expect(p1.pageInfo.nextCursor).toBeTruthy();

    const page2 = await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({
        q: tag,
        category: 'LAND',
        sort: 'land_area_asc',
        limit: '2',
        cursor: p1.pageInfo.nextCursor!,
      })
      .expect(200);
    const p2 = page2.body as {
      items: Array<{ propertyCode: string }>;
      pageInfo: { hasMore: boolean; nextCursor: string | null };
    };
    const combinedCodes = [...p1.items, ...p2.items].map((i) => i.propertyCode);
    expect(new Set(combinedCodes).size).toBe(combinedCodes.length);

    // Mismatched cursor against different sort/filter -> 400
    await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({
        q: tag,
        category: 'LAND',
        sort: 'land_area_desc',
        cursor: p1.pageInfo.nextCursor!,
      })
      .expect(400);
  });

  it('4. enforces PostGIS MapLibre FeatureCollection, privacy radius, unmappedMatchingCount, and GIST bounds validation', async () => {
    // Bounding box covering Kanchanpur only (west 80.05..east 80.35, south 28.45..north 29.10)
    const mapRes = await request(app.getHttpServer())
      .get('/api/v1/properties/map')
      .query({
        q: tag,
        west: '80.05',
        south: '28.45',
        east: '80.35',
        north: '29.10',
      })
      .expect(200);

    const fc = mapRes.body as {
      type: string;
      features: Array<{
        id: string;
        geometry: { type: string; coordinates: [number, number] };
        properties: Record<string, unknown>;
      }>;
      totalMappedCount: number;
      unmappedMatchingCount: number;
    };

    expect(fc.type).toBe('FeatureCollection');
    // Only landTeraiMappedIn has publicLocation in Kanchanpur bbox;
    // landPunarbas has exact GPS with publicPrecision=NONE -> MUST NOT appear as a pin!
    // landKathmanduMappedOut is mapped outside Kanchanpur bbox -> NOT in features AND NOT in unmappedMatchingCount!
    expect(fc.features.map((f) => f.id)).toEqual([codes.landTeraiMappedIn]);
    expect(fc.totalMappedCount).toBe(1);
    // Unmapped matching with q=tag: landPunarbas, flatRent, historicalTypeListing = 3
    expect(fc.unmappedMatchingCount).toBe(3);

    const feature = fc.features[0];
    expect(feature.geometry.type).toBe('Point');
    expect(feature.geometry.coordinates[0]).toBeCloseTo(80.175, 5);
    expect(feature.geometry.coordinates[1]).toBeCloseTo(28.965, 5);
    expect(feature.properties.isAdministrativeReferencePin).toBe(true);
    expect(feature.properties.publicRadiusMeters).toBe(600);
    expect(feature.properties).not.toHaveProperty('exactLatitude');
    expect(feature.properties).not.toHaveProperty('ownerUserId');

    // Invalid bounds rejected with 400
    await request(app.getHttpServer())
      .get('/api/v1/properties/map')
      .query({ west: '81', south: '28', east: '80', north: '29' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/v1/properties/map')
      .query({ west: '80', south: '28', east: '80', north: '29' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/v1/properties/map')
      .query({ west: '70', south: '28', east: '95', north: '29' })
      .expect(400);
  });

  it('5. serves Featured, Detail, and Sold Showcase securely and immediately revokes public visibility on owner sold-showcase opt-out', async () => {
    // Featured order & expired featuredUntil exclusion
    const featRes = await request(app.getHttpServer())
      .get('/api/v1/properties/featured')
      .query({ category: 'LAND', limit: '24' })
      .expect(200);
    const featCodes = (
      featRes.body as { items: Array<{ propertyCode: string }> }
    ).items.map((i) => i.propertyCode);
    expect(featCodes).toContain(codes.landPunarbas);
    expect(featCodes).toContain(codes.landTeraiMappedIn);
    expect(featCodes).not.toContain(codes.landKathmanduMappedOut);
    expect(featCodes).not.toContain(codes.soldShowcaseOptIn);
    expect(featCodes.indexOf(codes.landPunarbas)).toBeLessThan(
      featCodes.indexOf(codes.landTeraiMappedIn),
    );

    // Detail lookup by slug & propertyCode (active) + zero secret leaks
    const detailRes = await request(app.getHttpServer())
      .get(`/api/v1/properties/${codes.landPunarbas}`)
      .expect(200);
    const detailText = JSON.stringify(detailRes.body);
    expect(detailText).not.toContain('SECRET-KITTA-9911');
    expect(detailText).not.toContain('SECRET-SHEET-22');
    expect(detailText).not.toContain('SECRET-STREET-NOTE-DO-NOT-LEAK');
    expect(detailText).not.toContain('SECRET_LALPURJA_PDF');
    expect(detailText).not.toContain('DOC-SECRET-777');
    expect(detailText).not.toContain('28.5321456');
    expect(detailText).not.toContain('80.1456789');
    expect(detailText).not.toContain('Sita Confidential Owner');
    expect(detailText).not.toContain(ownerUserId);
    expect(detailText).not.toContain('rrjp-public-media-clean');

    // Existing Stage 3.2/3.3/3.4 authenticated UUID GET /properties/:id STILL works, while unauthenticated UUID GET fails 401!
    await request(app.getHttpServer())
      .get(`/api/v1/properties/${ids.landPunarbas}`)
      .expect(401);
    const ownerUuidRes = await request(app.getHttpServer())
      .get(`/api/v1/properties/${ids.landPunarbas}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(200);
    expect(ownerUuidRes.headers['cache-control']).toBe('private, no-store');

    // Sold Showcase (includes Kathmandu month 2026-12, zero price fields!)
    const showcaseRes = await request(app.getHttpServer())
      .get('/api/v1/properties/sold-showcase')
      .query({ month: '2026-12', limit: '50' })
      .expect(200);
    const showcaseItems = (
      showcaseRes.body as { items: Array<Record<string, unknown>> }
    ).items;
    const targetSold = showcaseItems.find(
      (i) => i.propertyCode === codes.soldShowcaseOptIn,
    );
    expect(targetSold).toBeTruthy();
    expect(JSON.stringify(targetSold)).not.toContain('5555555');
    expect(JSON.stringify(targetSold)).not.toContain('askingPriceNpr');
    expect(JSON.stringify(targetSold)).not.toContain('priceUnit');
    expect(JSON.stringify(targetSold)).not.toContain('SOLD-KITTA-HIDDEN');
    expect(targetSold?.publicSoldMonth).toBe('2026-12');

    await request(app.getHttpServer())
      .get('/api/v1/properties/sold-showcase')
      .query({ month: '2026-13' })
      .expect(400);

    // Owner Sold Showcase Opt-Out immediately removes from showcase, detail, AND public media
    await request(app.getHttpServer())
      .patch(
        `/api/v1/properties/${ids.soldShowcaseOptIn}/sold-showcase-preference`,
      )
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ expectedVersion: 1, allowPublicSoldShowcase: false })
      .expect(200);

    const showcaseAfterOptOut = await request(app.getHttpServer())
      .get('/api/v1/properties/sold-showcase')
      .query({ month: '2026-12' })
      .expect(200);
    expect(
      (
        showcaseAfterOptOut.body as { items: Array<{ propertyCode: string }> }
      ).items.some((i) => i.propertyCode === codes.soldShowcaseOptIn),
    ).toBe(false);

    await request(app.getHttpServer())
      .get(`/api/v1/properties/${slugs.soldShowcaseOptIn}`)
      .expect(404);
    await request(app.getHttpServer())
      .get(
        `/api/v1/public/properties/${ids.soldShowcaseOptIn}/media/${mediaIds.soldShowcaseOptIn}/access`,
      )
      .expect(404);
  });

  it('6. enforces strict input validation, anti-injection, rate-limit headers, and private write boundaries', async () => {
    // Public mutation still requires auth
    await request(app.getHttpServer())
      .post('/api/v1/properties')
      .send({ title: 'Unauthorized draft' })
      .expect(401);

    // Reject arbitrary ORM/SQL params, oversized limit, >20 amenities, SQL injection string stays safe
    await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ where: '{"deletedAt":{"not":null}}' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ orderBy: 'ownerUserId' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ limit: '51' })
      .expect(400);

    const tooManyAmenities = Array.from({ length: 21 }, () =>
      randomUUID(),
    ).join(',');
    await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ amenityIds: tooManyAmenities })
      .expect(400);

    // Parameterized SQL injection test in q returns 200 with zero matches & zero DB error
    const sqliRes = await request(app.getHttpServer())
      .get('/api/v1/properties')
      .query({ q: "' OR 1=1; DROP TABLE app.properties; --" })
      .expect(200);
    expect((sqliRes.body as { items: unknown[] }).items).toEqual([]);

    // Confirm ThrottlerGuard active (X-RateLimit headers emitted on public endpoints)
    const rateRes = await request(app.getHttpServer())
      .get('/api/v1/property-types')
      .expect(200);
    expect(rateRes.headers['x-ratelimit-limit']).toBeDefined();
  });
});
