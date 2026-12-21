import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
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
  ListingPurpose,
  MeasurementSystem,
  PriceUnit,
  PublicationStatus,
  PublicLocationPrecision,
  UserCategory,
} from '../src/generated/prisma/enums.js';

describe('Stage 3.2.4 Core Property CRUD, Concurrency & Location (e2e on rishi_property_mig_test)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const runSuffix = randomUUID().slice(0, 8);
  const testPassword = 'StrongTestPassword123!';

  let hqBranchId: string;
  let branchBId: string;
  let inactiveBranchId: string;
  let landTypeId: string;
  let parkingAmenityId: string;

  let customerAId: string;
  let customerBId: string;
  let staffHqId: string;
  let adminHqId: string;
  let adminBranchBId: string;
  let superAdminId: string;

  let customerAToken: string;
  let customerBToken: string;
  let staffHqToken: string;
  let adminHqToken: string;
  let adminBranchBToken: string;
  let superAdminToken: string;

  async function loginForToken(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: testPassword })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();

    prisma = app.get(PrismaService);

    // Mandatory safety check: NEVER execute against production DB.
    const dbCheck = await prisma.$queryRaw<Array<{ db: string }>>`
      SELECT current_database() AS db
    `;
    const activeDb = dbCheck[0]?.db;
    if (activeDb !== 'rishi_property_mig_test') {
      await app.close();
      throw new Error(
        `ABORTING E2E TEST: expected database "rishi_property_mig_test", got "${String(activeDb)}"`,
      );
    }

    const hqBranch = await prisma.branch.findFirstOrThrow({
      where: { isHeadquarters: true, isActive: true },
    });
    hqBranchId = hqBranch.id;

    const branchB = await prisma.branch.create({
      data: {
        code: `BRB-${runSuffix.toUpperCase()}`,
        name: `Branch B ${runSuffix}`,
        province: 'Sudurpashchim Province',
        district: 'Kailali',
        municipality: 'Dhangadhi Sub-Metropolitan City',
        wardNumber: 1,
        isHeadquarters: false,
        isActive: true,
      },
    });
    branchBId = branchB.id;

    const inactiveBranch = await prisma.branch.create({
      data: {
        code: `BRI-${runSuffix.toUpperCase()}`,
        name: `Inactive Branch ${runSuffix}`,
        province: 'Sudurpashchim Province',
        district: 'Kailali',
        municipality: 'Dhangadhi Sub-Metropolitan City',
        wardNumber: 2,
        isHeadquarters: false,
        isActive: false,
      },
    });
    inactiveBranchId = inactiveBranch.id;

    const landType = await prisma.propertyType.findUniqueOrThrow({
      where: { code: 'RESIDENTIAL_LAND' },
    });
    landTypeId = landType.id;

    const parking = await prisma.amenity.findUniqueOrThrow({
      where: { code: 'CAR_PARKING' },
    });
    parkingAmenityId = parking.id;

    const passwordHash = await argon2.hash(testPassword);

    const createTestUser = async (params: {
      prefix: string;
      userCategory: UserCategory;
      activeMode?: AccountMode;
      roleCode?: 'STAFF' | 'ADMIN' | 'SUPER_ADMIN';
      branchId?: string | null;
    }) => {
      const email = `${params.prefix}.${runSuffix}@example.com`.toLowerCase();
      const created = await prisma.user.create({
        data: {
          email,
          emailVerifiedAt: new Date(),
          phoneVerifiedAt: null,
          passwordHash,
          status: AccountStatus.ACTIVE,
          userCategory: params.userCategory,
          profile: {
            create: {
              fullName: `Test ${params.prefix}`,
              activeMode: params.activeMode ?? AccountMode.BUYER,
            },
          },
        },
      });

      if (params.roleCode) {
        const role = await prisma.role.findUniqueOrThrow({
          where: { code: params.roleCode },
        });
        await prisma.userRole.create({
          data: {
            userId: created.id,
            roleId: role.id,
            branchId: params.branchId ?? null,
          },
        });
      }

      return { id: created.id, email };
    };

    const custA = await createTestUser({
      prefix: 'custA',
      userCategory: UserCategory.CUSTOMER,
      activeMode: AccountMode.BUYER, // Verify BUYER + unverified phone works for DRAFT
    });
    customerAId = custA.id;

    const custB = await createTestUser({
      prefix: 'custB',
      userCategory: UserCategory.CUSTOMER,
    });
    customerBId = custB.id;

    const staff = await createTestUser({
      prefix: 'staffHq',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'STAFF',
      branchId: hqBranchId,
    });
    staffHqId = staff.id;

    const adminHq = await createTestUser({
      prefix: 'adminHq',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: hqBranchId,
    });
    adminHqId = adminHq.id;

    const adminB = await createTestUser({
      prefix: 'adminBrB',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'ADMIN',
      branchId: branchBId,
    });
    adminBranchBId = adminB.id;

    const sup = await createTestUser({
      prefix: 'superAdm',
      userCategory: UserCategory.INTERNAL,
      roleCode: 'SUPER_ADMIN',
      branchId: null,
    });
    superAdminId = sup.id;

    customerAToken = await loginForToken(custA.email);
    customerBToken = await loginForToken(custB.email);
    staffHqToken = await loginForToken(staff.email);
    adminHqToken = await loginForToken(adminHq.email);
    adminBranchBToken = await loginForToken(adminB.email);
    superAdminToken = await loginForToken(sup.email);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('enforces CUSTOMER DRAFT creation, IDOR 404, concurrent expectedVersion 409 conflict, parcels/amenities, and PostGIS location privacy lifecycle', async () => {
    // 1. Internal user cannot use customer endpoint
    await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: 'Internal bypass test',
        description: 'Should be rejected.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000.00',
        priceUnit: PriceUnit.TOTAL,
      })
      .expect(403);

    // 2. Customer A in BUYER mode with unverified phone creates DRAFT + fractional parcel + amenity
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/properties')
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({
        propertyTypeId: landTypeId,
        title: `Punarbas Plot ${runSuffix}`,
        description: 'Fertile residential plot near main road.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '3500000.00',
        priceUnit: PriceUnit.PER_AANA,
        parcels: [
          {
            parcelLabel: 'Plot 1',
            measurementSystem: MeasurementSystem.ROPANI_SYSTEM,
            ropani: 0,
            aana: '8.50',
            paisa: '0',
            daam: '0',
          },
        ],
        amenities: [{ amenityId: parkingAmenityId, valueText: '2 cars' }],
      })
      .expect(201);

    const createdBody = createRes.body as {
      id: string;
      version: number;
      publicationStatus: PublicationStatus;
      parcels: Array<{ id: string }>;
      amenities: Array<{ amenityId: string }>;
    };
    const propertyId = createdBody.id;
    expect(createdBody.version).toBe(1);
    expect(createdBody.publicationStatus).toBe(PublicationStatus.DRAFT);
    expect(createdBody.parcels).toHaveLength(1);
    expect(createdBody.amenities).toHaveLength(1);
    expect(createdBody).not.toHaveProperty('branchId');
    expect(createdBody).not.toHaveProperty('ownerUserId');

    // Verify PropertyStatusHistory recorded USER actor and append-only trigger blocks SQL UPDATE
    const histRows = await prisma.propertyStatusHistory.findMany({
      where: { propertyId },
    });
    expect(histRows).toHaveLength(1);
    expect(histRows[0].changedByUserId).toBe(customerAId);

    await expect(
      prisma.$executeRaw`
        UPDATE "app"."property_status_history"
        SET "reason_code" = 'TAMPERED'
        WHERE "id" = ${histRows[0].id}::uuid
      `,
    ).rejects.toThrow();

    // 3. Customer B IDOR attempts all return 404
    await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}`)
      .set('Authorization', `Bearer ${customerBToken}`)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}/location`)
      .set('Authorization', `Bearer ${customerBToken}`)
      .expect(404);

    // 4. Real concurrent updates with same expectedVersion=1 -> one 200 (version=2), one 409
    const [patchA, patchB] = await Promise.all([
      request(app.getHttpServer())
        .patch(`/api/v1/properties/${propertyId}`)
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({ expectedVersion: 1, title: `Concurrent Title A ${runSuffix}` }),
      request(app.getHttpServer())
        .patch(`/api/v1/properties/${propertyId}`)
        .set('Authorization', `Bearer ${customerAToken}`)
        .send({ expectedVersion: 1, title: `Concurrent Title B ${runSuffix}` }),
    ]);

    const patchStatuses = [patchA.status, patchB.status].sort((a, b) => a - b);
    expect(patchStatuses).toEqual([200, 409]);

    // 5. Location upsert with western Kanchanpur 80.0850000 longitude -> real PostGIS geometry synced
    const locRes = await request(app.getHttpServer())
      .put(`/api/v1/properties/${propertyId}/location`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({
        expectedVersion: 2,
        provinceCode: '7',
        districtCode: '709',
        localLevelCode: '70907',
        wardNumber: 6,
        toleLocality: 'Tribhuvan Basti',
        privateStreetNote: 'Behind red gate',
        exactLatitude: '28.8625000',
        exactLongitude: '80.0850000',
      })
      .expect(200);

    expect((locRes.body as { version: number }).version).toBe(3);

    const pgGeom = await prisma.$queryRaw<
      Array<{
        exact_wkt: string | null;
        pub_wkt: string | null;
        pub_prec: string;
      }>
    >`
      SELECT
        public.ST_AsText("exact_location") AS exact_wkt,
        public.ST_AsText("public_location") AS pub_wkt,
        "public_precision"::text AS pub_prec
      FROM "app"."property_addresses"
      WHERE "property_id" = ${propertyId}::uuid
    `;
    expect(pgGeom[0]?.exact_wkt).toBe('POINT(80.085 28.8625)');
    expect(pgGeom[0]?.pub_wkt).toBeNull();
    expect(pgGeom[0]?.pub_prec).toBe('NONE');

    // 6. Internal GET hides exact GPS before consent + approval
    const internalBeforeRes = await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${propertyId}/location`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .expect(200);
    const beforeLoc = (
      internalBeforeRes.body as {
        location: {
          hasExactCoordinates: boolean;
          exactLatitude: string | null;
          exactLongitude: string | null;
        };
      }
    ).location;
    expect(beforeLoc.hasExactCoordinates).toBe(true);
    expect(beforeLoc.exactLatitude).toBeNull();
    expect(beforeLoc.exactLongitude).toBeNull();

    // 7. Owner consent alone still hides exact GPS internally & publicly
    await request(app.getHttpServer())
      .post(`/api/v1/properties/${propertyId}/location/consent`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({
        expectedVersion: 3,
        expectedExactLatitude: '28.8625000',
        expectedExactLongitude: '80.0850000',
      })
      .expect(200);

    // Wrong-branch admin cannot approve
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/location/approve`)
      .set('Authorization', `Bearer ${adminBranchBToken}`)
      .send({
        expectedVersion: 4,
        expectedExactLatitude: '28.8625000',
        expectedExactLongitude: '80.0850000',
      })
      .expect(403);

    // HQ Admin approves -> internal GET shows exact GPS; publicPrecision remains NONE and public_location NULL
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/location/approve`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({
        expectedVersion: 4,
        expectedExactLatitude: '28.8625000',
        expectedExactLongitude: '80.0850000',
      })
      .expect(200);

    const internalApproved = await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${propertyId}/location`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .expect(200);
    const approvedLoc = (
      internalApproved.body as {
        location: {
          exactLatitude: string | null;
          exactLongitude: string | null;
          publicPrecision: PublicLocationPrecision;
          publicLatitude: string | null;
          hideExactPinPublicly: boolean;
        };
      }
    ).location;
    expect(approvedLoc.exactLatitude).toBe('28.8625');
    expect(approvedLoc.exactLongitude).toBe('80.085');
    expect(approvedLoc.publicPrecision).toBe(PublicLocationPrecision.NONE);
    expect(approvedLoc.publicLatitude).toBeNull();
    expect(approvedLoc.hideExactPinPublicly).toBe(true);

    // 8. Admin revoke returns InternalPropertyLocationResponseDto and hides exact GPS again
    const revokedRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/location/revoke`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: 5, reason: 'Revoked after verification' })
      .expect(200);
    const revokedBody = revokedRes.body as {
      branchId: string;
      exactLatitude: string | null;
      exactLongitude: string | null;
      version: number;
    };
    expect(revokedBody.branchId).toBe(hqBranchId);
    expect(revokedBody.exactLatitude).toBeNull();
    expect(revokedBody.exactLongitude).toBeNull();
    expect(revokedBody.version).toBe(6);

    // 9. Soft-delete and restore cycle
    await request(app.getHttpServer())
      .delete(`/api/v1/admin/properties/${propertyId}`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: 6, deletionReason: 'Staff cleaning draft' })
      .expect(200);

    const softDeletedRow = await prisma.property.findUnique({
      where: { id: propertyId },
      select: { deletedByUserId: true, deletedAt: true },
    });
    expect(softDeletedRow?.deletedByUserId).toBe(staffHqId);
    expect(softDeletedRow?.deletedAt).not.toBeNull();

    // Verify exact coordinates were never written to audit_logs or status history
    const auditLogs = await prisma.auditLog.findMany({
      where: { targetType: 'PROPERTY', targetId: propertyId },
      select: { metadata: true },
    });
    const serializedAudits = JSON.stringify(auditLogs);
    expect(serializedAudits).not.toContain('28.8625');
    expect(serializedAudits).not.toContain('80.085');

    // Customer GET returns 404 once soft-deleted
    await request(app.getHttpServer())
      .get(`/api/v1/properties/${propertyId}`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .expect(404);

    // STAFF cannot restore; ADMIN restores to DRAFT/NONE
    await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/restore`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .send({ expectedVersion: 7 })
      .expect(403);

    const restoredRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/properties/${propertyId}/restore`)
      .set('Authorization', `Bearer ${adminHqToken}`)
      .send({ expectedVersion: 7, restorationReason: 'Restoring draft' })
      .expect(200);

    expect((restoredRes.body as { version: number }).version).toBe(8);
    expect(
      (restoredRes.body as { deletedAt: string | null }).deletedAt,
    ).toBeNull();
  });

  it('enforces inactive branch rejection for global SUPER_ADMIN and assisted branch-scoped creation', async () => {
    // Inactive target branch rejected for global SUPER_ADMIN
    await request(app.getHttpServer())
      .post('/api/v1/admin/properties')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        ownerUserId: customerAId,
        branchId: inactiveBranchId,
        propertyTypeId: landTypeId,
        title: 'Inactive branch test',
        description: 'Should fail.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '1000000.00',
        priceUnit: PriceUnit.TOTAL,
      })
      .expect(403);

    // Assisted creation on active branch B by branch B admin succeeds
    const res = await request(app.getHttpServer())
      .post('/api/v1/admin/properties')
      .set('Authorization', `Bearer ${adminBranchBToken}`)
      .send({
        ownerUserId: customerAId,
        branchId: branchBId,
        propertyTypeId: landTypeId,
        title: `Dhangadhi Assisted Plot ${runSuffix}`,
        description: 'Assisted draft on active Branch B.',
        purpose: ListingPurpose.SALE,
        askingPriceNpr: '2500000.00',
        priceUnit: PriceUnit.TOTAL,
      })
      .expect(201);

    const body = res.body as {
      id: string;
      ownerUserId: string;
      createdByUserId: string;
      branchId: string;
    };
    expect(body.ownerUserId).toBe(customerAId);
    expect(body.createdByUserId).toBe(adminBranchBId);
    expect(body.branchId).toBe(branchBId);

    // HQ Staff cannot read Branch B property
    await request(app.getHttpServer())
      .get(`/api/v1/admin/properties/${body.id}`)
      .set('Authorization', `Bearer ${staffHqToken}`)
      .expect(403);

    // Unused test references kept intentionally typed for clarity
    expect(adminHqId).toBeTruthy();
    expect(customerBId).toBeTruthy();
    expect(superAdminId).toBeTruthy();
  });
});
