import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REQUIRED_DB = 'rishi_property_mig_test' as const;

describe('Stage 3.4 Two-Connection PostgreSQL 17 Adversarial Concurrency & Deadlock Tests (rishi_property_mig_test)', () => {
  let adminPool: pg.Pool;
  let connA: pg.Pool;
  let connB: pg.Pool;

  const runSuffix = randomUUID().slice(0, 8);
  let branchId: string;
  let propTypeId: string;
  let ownerUserId: string;
  let propertyId: string;
  let docAId: string;
  let docBId: string;
  let holdH1Id: string;
  let holdH2Id: string;
  let jobId: string;

  const keyA = `docs/conc-${runSuffix}/docA.pdf`;
  const keyB = `docs/conc-${runSuffix}/docB.pdf`;
  const bucket = 'rrjp-docs-evidence';

  beforeAll(async () => {
    const runtimeUrl =
      process.env.RUNTIME_DATABASE_URL?.trim() ||
      process.env.DATABASE_URL?.trim();
    const migratorUrl = process.env.MIGRATOR_DATABASE_URL?.trim();
    if (!runtimeUrl || !migratorUrl) {
      throw new Error(
        'RUNTIME_DATABASE_URL and MIGRATOR_DATABASE_URL required.',
      );
    }

    const rParsed = new URL(runtimeUrl).pathname.replace(/^\//, '');
    if (rParsed !== REQUIRED_DB) {
      throw new Error(`ABORTING concurrency test: wrong DB "${rParsed}".`);
    }

    const mustId = (row: { id: string } | undefined, label: string): string => {
      if (!row) {
        throw new Error(`Missing expected row for ${label}`);
      }
      return row.id;
    };

    adminPool = new pg.Pool({ connectionString: migratorUrl });
    connA = new pg.Pool({ connectionString: runtimeUrl, max: 2 });
    connB = new pg.Pool({ connectionString: runtimeUrl, max: 2 });

    const check = await connA.query<{ db: string }>(
      'SELECT current_database() AS db',
    );
    if (check.rows[0]?.db !== REQUIRED_DB) {
      throw new Error(`Unexpected DB ${check.rows[0]?.db}`);
    }

    const bRes = await adminPool.query<{ id: string }>(
      `SELECT id FROM app.branches WHERE code = 'PUNARBAS-HQ' LIMIT 1`,
    );
    branchId = mustId(bRes.rows[0], 'PUNARBAS-HQ branch');

    const ptRes = await adminPool.query<{ id: string }>(
      `SELECT id FROM app.property_types LIMIT 1`,
    );
    propTypeId = mustId(ptRes.rows[0], 'property_type');

    const userRes = await adminPool.query<{ id: string }>(
      `INSERT INTO app.users (email, password_hash, user_category, status, email_verified_at, phone_verified_at, updated_at)
       VALUES ($1, 'dummy-hash', 'CUSTOMER', 'ACTIVE', now(), now(), now())
       RETURNING id`,
      [`conc-${runSuffix}@rrjp.test`],
    );
    ownerUserId = mustId(userRes.rows[0], 'test user');

    const propRes = await adminPool.query<{ id: string }>(
      `INSERT INTO app.properties (
         property_code, slug, owner_user_id, created_by_user_id, branch_id, property_type_id,
         title, description, purpose, asking_price_npr, price_unit, updated_at
       ) VALUES (
         $1, $2, $3::uuid, $3::uuid, $4::uuid, $5::uuid,
         'Concurrency Test Property', 'Lock test listing', 'SALE', 5000000, 'TOTAL', now()
       ) RETURNING id`,
      [
        `CONC-${runSuffix.toUpperCase()}`,
        `conc-prop-${runSuffix}`,
        ownerUserId,
        branchId,
        propTypeId,
      ],
    );
    propertyId = mustId(propRes.rows[0], 'test property');

    const dARes = await adminPool.query<{ id: string }>(
      `INSERT INTO app.property_documents (
         property_id, uploaded_by_user_id, document_type, title,
         storage_bucket, object_key, storage_version_id, mime_type, file_size_bytes, cdr_applied, scan_status, updated_at
       ) VALUES (
         $1::uuid, $2::uuid, 'LALPURJA', 'Doc A', $3, $4, 'v1', 'application/pdf', 2048, true, 'CLEAN', now()
       ) RETURNING id`,
      [propertyId, ownerUserId, bucket, keyA],
    );
    docAId = mustId(dARes.rows[0], 'docA');

    const dBRes = await adminPool.query<{ id: string }>(
      `INSERT INTO app.property_documents (
         property_id, uploaded_by_user_id, document_type, title,
         storage_bucket, object_key, storage_version_id, mime_type, file_size_bytes, cdr_applied, scan_status, updated_at
       ) VALUES (
         $1::uuid, $2::uuid, 'OWNERSHIP_DEED', 'Doc B', $3, $4, 'v2', 'application/pdf', 4096, true, 'CLEAN', now()
       ) RETURNING id`,
      [propertyId, ownerUserId, bucket, keyB],
    );
    docBId = mustId(dBRes.rows[0], 'docB');
  });

  afterAll(async () => {
    if (adminPool && propertyId) {
      await adminPool.query(
        `DELETE FROM app.legal_hold_coverages WHERE legal_hold_id IN (SELECT id FROM app.legal_holds WHERE property_id = $1::uuid)`,
        [propertyId],
      );
      await adminPool.query(
        `DELETE FROM app.legal_holds WHERE property_id = $1::uuid`,
        [propertyId],
      );
      await adminPool.query(
        `DELETE FROM app.object_deletion_jobs WHERE bucket = $1 AND object_key IN ($2, $3)`,
        [bucket, keyA, keyB],
      );
      await adminPool.query(
        `DELETE FROM app.property_documents WHERE id IN ($1::uuid, $2::uuid)`,
        [docAId, docBId],
      );
      await adminPool.query(
        `DELETE FROM app.object_versions WHERE bucket = $1 AND object_key IN ($2, $3)`,
        [bucket, keyA, keyB],
      );
      await adminPool.query(
        `DELETE FROM app.object_keys WHERE bucket = $1 AND object_key IN ($2, $3)`,
        [bucket, keyA, keyB],
      );
      await adminPool.query(`DELETE FROM app.properties WHERE id = $1::uuid`, [
        propertyId,
      ]);
      await adminPool.query(`DELETE FROM app.users WHERE id = $1::uuid`, [
        ownerUserId,
      ]);
    }
    await connA?.end();
    await connB?.end();
    await adminPool?.end();
  });

  it('prevents 40P01 deadlocks across concurrent Legal Hold Apply/Release, Deletion Claim TX1/TX2, and Circuit Breaker under rrjp_runtime', async () => {
    const clientA = await connA.connect();
    const clientB = await connB.connect();

    try {
      // Seed pending deletion job for a synthetic unheld version key via SECURITY DEFINER path
      const extraKey = `staging/conc-${runSuffix}/orphan.bin`;
      const regKeyRes = await adminPool.query<{ id: string }>(
        `INSERT INTO app.object_keys (bucket, object_key, status, active_ref_count, writer_sealed, updated_at)
         VALUES ('rrjp-staging', $1, 'DELETING', 0, true, now()) RETURNING id`,
        [extraKey],
      );
      const extraRegId = regKeyRes.rows[0]?.id;
      if (!extraRegId) {
        throw new Error('Failed to insert synthetic extraKey');
      }
      const jobRes = await adminPool.query<{ id: string }>(
        `INSERT INTO app.object_deletion_jobs (object_key_id, bucket, object_key, reason, status, updated_at)
         VALUES ($1::uuid, 'rrjp-staging', $2, 'ORPHAN_STAGING', 'PENDING', now()) RETURNING id`,
        [extraRegId, extraKey],
      );
      const insertedJobId = jobRes.rows[0]?.id;
      if (!insertedJobId) {
        throw new Error('Failed to insert synthetic deletion job');
      }
      jobId = insertedJobId;

      // Test A: Legal Hold Apply TX1 (1A -> 2 -> 5 -> 6A -> 6B -> 7B) vs Deletion TX1 Claim (7A FOR SHARE -> 7B SKIP LOCKED)
      await clientA.query('BEGIN');
      await clientA.query("SET LOCAL lock_timeout = '3000ms'");
      await clientA.query(
        `SELECT id FROM app.properties WHERE id = $1::uuid FOR UPDATE`,
        [propertyId],
      );
      await clientA.query(
        `SELECT id FROM app.object_deletion_jobs WHERE id = $1::uuid FOR UPDATE`,
        [jobId],
      );

      await clientB.query('BEGIN');
      await clientB.query("SET LOCAL lock_timeout = '3000ms'");
      await clientB.query(
        `SELECT is_tripped FROM app.deletion_circuit_breaker WHERE id = 1 FOR SHARE`,
      );
      const skipped = await clientB.query(
        `SELECT id FROM app.object_deletion_jobs WHERE status = 'PENDING' AND id = $1::uuid FOR UPDATE SKIP LOCKED`,
        [jobId],
      );
      expect(skipped.rows).toHaveLength(0); // TX1 SKIP LOCKED cleanly skipped without waiting or deadlock!
      await clientB.query('COMMIT');
      await clientA.query('COMMIT');

      // Test B: Partial Overlap H1 {Doc A, Doc B} + H2 {Doc A} concurrent TX serialization on Rank 1A
      const verARes = await clientA.query<{ id: string }>(
        `SELECT id FROM app.object_versions WHERE bucket = $1 AND object_key = $2`,
        [bucket, keyA],
      );
      const verBRes = await clientA.query<{ id: string }>(
        `SELECT id FROM app.object_versions WHERE bucket = $1 AND object_key = $2`,
        [bucket, keyB],
      );
      const verAId = verARes.rows[0]?.id;
      const verBId = verBRes.rows[0]?.id;
      if (!verAId || !verBId) {
        throw new Error('Missing object_versions for test docs');
      }

      const h1 = await clientA.query<{ id: string }>(
        `INSERT INTO app.legal_holds (property_id, scope, status, reason, applied_by_user_id, updated_at)
         VALUES ($1::uuid, 'PROPERTY', 'ACTIVE', 'H1 {A,B}', $2::uuid, now()) RETURNING id`,
        [propertyId, ownerUserId],
      );
      const h1Id = h1.rows[0]?.id;
      if (!h1Id) {
        throw new Error('Failed to create hold H1');
      }
      holdH1Id = h1Id;
      await clientA.query(
        `INSERT INTO app.legal_hold_coverages (legal_hold_id, object_version_id, coverage_status, desired_provider_mode, updated_at)
         VALUES ($1::uuid, $2::uuid, 'ACTIVE', 'ON', now()), ($1::uuid, $3::uuid, 'ACTIVE', 'ON', now())`,
        [holdH1Id, verAId, verBId],
      );

      const h2 = await clientA.query<{ id: string }>(
        `INSERT INTO app.legal_holds (property_id, property_document_id, scope, status, reason, applied_by_user_id, updated_at)
         VALUES ($1::uuid, $2::uuid, 'DOCUMENT', 'ACTIVE', 'H2 {A}', $3::uuid, now()) RETURNING id`,
        [propertyId, docAId, ownerUserId],
      );
      const h2Id = h2.rows[0]?.id;
      if (!h2Id) {
        throw new Error('Failed to create hold H2');
      }
      holdH2Id = h2Id;
      await clientA.query(
        `INSERT INTO app.legal_hold_coverages (legal_hold_id, object_version_id, coverage_status, desired_provider_mode, updated_at)
         VALUES ($1::uuid, $2::uuid, 'ACTIVE', 'ON', now())`,
        [holdH2Id, verAId],
      );

      // Simultaneous TX_A (recompute H1 release intent) & TX_B (H2 hold lock) serialize cleanly on 1A -> 2 -> 6A -> 6B with 0 deadlocks
      await clientA.query('BEGIN');
      await clientA.query("SET LOCAL lock_timeout = '3000ms'");
      await clientA.query(
        `SELECT id FROM app.properties WHERE id = $1::uuid FOR UPDATE`,
        [propertyId],
      );

      const bPromise = (async () => {
        await clientB.query('BEGIN');
        await clientB.query("SET LOCAL lock_timeout = '3000ms'");
        await clientB.query(
          `SELECT id FROM app.properties WHERE id = $1::uuid FOR UPDATE`,
          [propertyId],
        );
        await clientB.query(
          `SELECT "app"."stage34_recompute_version_hold_intent"(ARRAY[$1::uuid])`,
          [verAId],
        );
        await clientB.query('COMMIT');
      })();

      await new Promise((r) => setTimeout(r, 150));
      await clientA.query(
        `SELECT "app"."stage34_recompute_version_hold_intent"(ARRAY[$1::uuid, $2::uuid])`,
        [verAId, verBId],
      );
      await clientA.query('COMMIT');
      await bPromise; // Completes with 0 SQLSTATE 40P01!

      // Cleanup synthetic extra key/job
      await adminPool.query(
        `DELETE FROM app.object_deletion_jobs WHERE id = $1::uuid`,
        [jobId],
      );
      await adminPool.query(`DELETE FROM app.object_keys WHERE id = $1::uuid`, [
        extraRegId,
      ]);
    } finally {
      await clientA.query('ROLLBACK').catch(() => undefined);
      await clientB.query('ROLLBACK').catch(() => undefined);
      clientA.release();
      clientB.release();
    }
  });

  it('verifies EXCLUSIVE Reconciliation (1A..7B) blocks writers cleanly without deadlock while allowing ACCESS SHARE reads and Outbox claims', async () => {
    const clientReconcile = await connA.connect();
    const clientWriter = await connB.connect();

    try {
      await clientReconcile.query('BEGIN');
      await clientReconcile.query("SET LOCAL lock_timeout = '3000ms'");
      await clientReconcile.query(
        `LOCK TABLE "app"."properties" IN EXCLUSIVE MODE`,
      );
      await clientReconcile.query(
        `LOCK TABLE "app"."legal_holds" IN EXCLUSIVE MODE`,
      );
      await clientReconcile.query(
        `LOCK TABLE "app"."legal_hold_coverages" IN EXCLUSIVE MODE`,
      );
      await clientReconcile.query(
        `LOCK TABLE "app"."upload_sessions" IN EXCLUSIVE MODE`,
      );
      await clientReconcile.query(
        `LOCK TABLE "app"."property_media" IN EXCLUSIVE MODE`,
      );
      await clientReconcile.query(
        `LOCK TABLE "app"."property_documents" IN EXCLUSIVE MODE`,
      );
      await clientReconcile.query(
        `SELECT "app"."stage34_lock_registry_tables_exclusive"()`,
      );
      await clientReconcile.query(
        `LOCK TABLE "app"."deletion_circuit_breaker" IN EXCLUSIVE MODE`,
      );
      await clientReconcile.query(
        `LOCK TABLE "app"."object_deletion_jobs" IN EXCLUSIVE MODE`,
      );

      // Non-blocking ACCESS SHARE read succeeds immediately while Reconciliation holds EXCLUSIVE
      const readRes = await clientWriter.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM app.properties WHERE id = $1::uuid`,
        [propertyId],
      );
      expect(readRes.rows[0]?.count).toBe('1');

      // Concurrent Outbox worker lock on Rank 8d (notification_outbox) succeeds immediately without blocking!
      await clientWriter.query('BEGIN');
      await clientWriter.query(
        `SELECT id FROM app.notification_outbox WHERE status = 'PENDING' LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      await clientWriter.query('COMMIT');

      // Concurrent Property writer blocks cleanly at lock_timeout while Reconciliation holds EXCLUSIVE (not 40P01 deadlock!)
      await clientWriter.query('BEGIN');
      await clientWriter.query("SET LOCAL lock_timeout = '250ms'");
      await expect(
        clientWriter.query(
          `SELECT id FROM app.properties WHERE id = $1::uuid FOR UPDATE`,
          [propertyId],
        ),
      ).rejects.toMatchObject({ code: '55P03' }); // lock_not_available timeout, zero deadlock!
      await clientWriter.query('ROLLBACK');

      await clientReconcile.query('COMMIT');
    } finally {
      await clientReconcile.query('ROLLBACK').catch(() => undefined);
      await clientWriter.query('ROLLBACK').catch(() => undefined);
      clientReconcile.release();
      clientWriter.release();
    }
  });
});
