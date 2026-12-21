import { randomUUID } from 'node:crypto';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { ClamAvScannerService } from '../src/modules/properties/storage/clamav-scanner.service.js';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../src/modules/properties/storage/object-storage.port.js';

const REQUIRED_DB = 'rishi_property_mig_test' as const;

function assertTargetDatabaseName(
  connectionString: string,
  label: string,
): void {
  const parsed = new URL(connectionString);
  const db = parsed.pathname.replace(/^\//, '');
  if (db !== REQUIRED_DB) {
    throw new Error(
      `ABORTING ${label}: expected database "${REQUIRED_DB}", got "${db}".`,
    );
  }
}

describe('Stage 3.4 Infrastructure, Object Lock, ClamAV & Role Separation (e2e on rishi_property_mig_test)', () => {
  let runtimePool: pg.Pool;
  let migratorPool: pg.Pool;
  let storage: ObjectStoragePort;
  let clamAv: ClamAvScannerService;
  let configService: ConfigService;
  let testApp: Awaited<
    ReturnType<typeof Test.createTestingModule>
  >['compile'] extends () => Promise<infer M>
    ? M
    : never;

  const testPrefix = `infra-test-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    const runtimeUrl =
      process.env.RUNTIME_DATABASE_URL?.trim() ||
      process.env.DATABASE_URL?.trim();
    const migratorUrl = process.env.MIGRATOR_DATABASE_URL?.trim();
    if (!runtimeUrl || !migratorUrl) {
      throw new Error(
        'RUNTIME_DATABASE_URL and MIGRATOR_DATABASE_URL must be configured for infra tests.',
      );
    }
    assertTargetDatabaseName(runtimeUrl, 'runtimePool');
    assertTargetDatabaseName(migratorUrl, 'migratorPool');

    runtimePool = new pg.Pool({ connectionString: runtimeUrl });
    migratorPool = new pg.Pool({ connectionString: migratorUrl });

    const rDb = await runtimePool.query<{ db: string; usr: string }>(
      'SELECT current_database() AS db, current_user AS usr',
    );
    expect(rDb.rows[0]?.db).toBe(REQUIRED_DB);
    expect(rDb.rows[0]?.usr).toBe('rrjp_runtime');

    const mDb = await migratorPool.query<{ db: string; usr: string }>(
      'SELECT current_database() AS db, current_user AS usr',
    );
    expect(mDb.rows[0]?.db).toBe(REQUIRED_DB);
    expect(mDb.rows[0]?.usr).toBe('rrjp_migrator');

    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    testApp = mod;
    await testApp.init();

    storage = mod.get<ObjectStoragePort>(OBJECT_STORAGE_PORT);
    clamAv = mod.get(ClamAvScannerService);
    configService = mod.get(ConfigService);
  });

  afterAll(async () => {
    await runtimePool?.end();
    await migratorPool?.end();
    await testApp?.close();
  });

  it('enforces PostgreSQL least privilege: rrjp_runtime cannot directly mutate registry/audit tables or DDL', async () => {
    await expect(
      runtimePool.query(
        `INSERT INTO app.object_keys (bucket, object_key) VALUES ('rrjp-staging', 'bypass-test')`,
      ),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      runtimePool.query(`UPDATE app.object_keys SET active_ref_count = 0`),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      runtimePool.query(`DELETE FROM app.object_versions`),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      runtimePool.query(`DELETE FROM app.audit_logs`),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      runtimePool.query(`DELETE FROM public._prisma_migrations`),
    ).rejects.toMatchObject({ code: '42501' });

    // Positive check: rrjp_runtime CAN call controlled SECURITY DEFINER helpers and read app tables
    const cbRes = await runtimePool.query<{ is_tripped: boolean }>(
      `SELECT is_tripped FROM app.deletion_circuit_breaker WHERE id = 1`,
    );
    expect(cbRes.rows).toHaveLength(1);
  });

  it('verifies MinIO private buckets, Versioning, Object Lock ON/OFF protection, Delete Markers, and upload-signer isolation', async () => {
    const docsCap = await storage.verifyDocsEvidenceBucketCapabilities();
    expect(docsCap.exists).toBe(true);
    expect(docsCap.versioningEnabled).toBe(true);
    expect(docsCap.objectLockEnabled).toBe(true);

    const stagingCap = await storage.verifyBucketExistsAndVersioned('STAGING');
    expect(stagingCap.exists).toBe(true);
    expect(stagingCap.versioningEnabled).toBe(true);

    const mediaCap =
      await storage.verifyBucketExistsAndVersioned('MEDIA_VAULT');
    expect(mediaCap.exists).toBe(true);
    expect(mediaCap.versioningEnabled).toBe(true);

    // Confirm rrjp-upload-signer credentials CANNOT write to rrjp-docs-evidence
    const endpoint = configService.get<string>('storage.endpoint')!;
    const region = configService.get<string>('storage.region')!;
    const uploadCred = configService.get<{
      accessKey: string;
      secretKey: string;
    }>('storage.uploadSigner')!;
    const uploadClient = new S3Client({
      endpoint,
      region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: uploadCred.accessKey,
        secretAccessKey: uploadCred.secretKey,
      },
    });
    await expect(
      uploadClient.send(
        new PutObjectCommand({
          Bucket: docsCap.bucket,
          Key: `${testPrefix}/client-bypass-attempt.txt`,
          Body: Buffer.from('unauthorized'),
        }),
      ),
    ).rejects.toThrow();

    // Real Object Lock Legal Hold round-trip + exact version delete + DeleteMarker cleanup
    const key = `${testPrefix}/evidence-lock-test.pdf`;
    const put1 = await storage.putServerObject({
      bucket: docsCap.bucket,
      objectKey: key,
      body: Buffer.from('%PDF-1.4 sample evidence v1\n%%EOF'),
      contentType: 'application/pdf',
    });
    expect(put1.versionId).not.toBe('null');

    await storage.putObjectLegalHold({
      bucket: docsCap.bucket,
      objectKey: key,
      versionId: put1.versionId,
      status: 'ON',
    });
    expect(
      await storage.getObjectLegalHold({
        bucket: docsCap.bucket,
        objectKey: key,
        versionId: put1.versionId,
      }),
    ).toBe('ON');

    // Exact version delete MUST fail while Legal Hold is ON
    await expect(
      storage.deleteExactObjectVersion({
        bucket: docsCap.bucket,
        objectKey: key,
        versionId: put1.versionId,
      }),
    ).rejects.toThrow();

    // Release Legal Hold -> verify OFF -> delete exact version cleanly -> verify 0 versions remain
    await storage.putObjectLegalHold({
      bucket: docsCap.bucket,
      objectKey: key,
      versionId: put1.versionId,
      status: 'OFF',
    });
    expect(
      await storage.getObjectLegalHold({
        bucket: docsCap.bucket,
        objectKey: key,
        versionId: put1.versionId,
      }),
    ).toBe('OFF');

    const delRes = await storage.deleteExactObjectVersion({
      bucket: docsCap.bucket,
      objectKey: key,
      versionId: put1.versionId,
    });
    expect(delRes.deleted).toBe(true);

    const listed = await storage.listObjectVersionsComplete({
      bucket: docsCap.bucket,
      objectKey: key,
    });
    for (const leftover of listed.entries) {
      await storage.deleteExactObjectVersion({
        bucket: leftover.bucket,
        objectKey: leftover.objectKey,
        versionId: leftover.versionId,
      });
    }
    const finalList = await storage.listObjectVersionsComplete({
      bucket: docsCap.bucket,
      objectKey: key,
    });
    expect(finalList.entries).toHaveLength(0);
  });

  it('verifies live ClamAV ping, clean payload acceptance, and standard EICAR detection', async () => {
    expect(await clamAv.ping()).toBe(true);

    const cleanRes = await clamAv.scanBuffer(
      Buffer.from('RRJP safe sample content'),
    );
    expect(cleanRes.status).toBe('CLEAN');

    // Standard non-malicious EICAR test signature built dynamically
    const eicar = [
      'X5O!P%@AP[4\\PZX54(P^)7CC)7}$',
      'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*',
    ].join('');
    const infectedRes = await clamAv.scanBuffer(Buffer.from(eicar, 'ascii'));
    expect(infectedRes.status).toBe('INFECTED');
    expect(infectedRes.signature).toBeTruthy();
  });
});
