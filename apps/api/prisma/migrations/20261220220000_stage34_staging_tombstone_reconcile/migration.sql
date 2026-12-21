-- Stage 3.4.2 Quarantine Tombstone & Late-Write Staging Orphan Reopen Helper
-- Allows rrjp_runtime to safely reopen a DELETED staging key to DELETING when bucket-level
-- reconciliation discovers a late physical object version, while respecting reference counts
-- and blocking legal holds.

CREATE OR REPLACE FUNCTION "app"."stage34_reopen_key_for_orphan_cleanup"(
  p_bucket text,
  p_object_key text
)
RETURNS UUID
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
DECLARE
  v_key RECORD;
BEGIN
  SELECT * INTO v_key
    FROM "app"."object_keys"
   WHERE "bucket" = p_bucket AND "object_key" = p_object_key
   FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO "app"."object_keys" (
      "bucket", "object_key", "status", "active_ref_count", "writer_sealed", "updated_at"
    ) VALUES (
      p_bucket, p_object_key, 'DELETING'::"app"."ObjectKeyStatus", 0, false, now()
    )
    RETURNING * INTO v_key;
    RETURN v_key."id";
  END IF;

  IF v_key."active_ref_count" <> 0 THEN
    RAISE EXCEPTION 'Cannot reopen ObjectKey %/% with active_ref_count=%.', p_bucket, p_object_key, v_key."active_ref_count";
  END IF;

  IF EXISTS (
    SELECT 1
      FROM "app"."object_versions" ov
      INNER JOIN "app"."legal_hold_coverages" lhc ON lhc."object_version_id" = ov."id"
     WHERE ov."object_key_id" = v_key."id"
       AND lhc."coverage_status" IN (
         'ACTIVE'::"app"."LegalHoldCoverageStatus",
         'RELEASE_PENDING'::"app"."LegalHoldCoverageStatus",
         'RELEASE_FAILED'::"app"."LegalHoldCoverageStatus"
       )
  ) THEN
    RAISE EXCEPTION 'Active/pending LegalHoldCoverage blocks orphan deletion for %/%.', p_bucket, p_object_key;
  END IF;

  IF v_key."status" <> 'DELETING'::"app"."ObjectKeyStatus" THEN
    UPDATE "app"."object_keys"
       SET "status" = 'DELETING'::"app"."ObjectKeyStatus",
           "deleted_at" = NULL,
           "updated_at" = now()
     WHERE "id" = v_key."id";
  END IF;

  RETURN v_key."id";
END;
$$ LANGUAGE plpgsql;

REVOKE ALL ON FUNCTION "app"."stage34_reopen_key_for_orphan_cleanup"(text, text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rrjp_runtime') THEN
    GRANT EXECUTE ON FUNCTION "app"."stage34_reopen_key_for_orphan_cleanup"(text, text) TO rrjp_runtime;
  END IF;
END;
$$;
