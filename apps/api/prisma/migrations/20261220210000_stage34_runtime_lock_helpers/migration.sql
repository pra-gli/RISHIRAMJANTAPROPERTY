-- Stage 3.4 Runtime Row/Table Lock Helpers
-- Preserves least-privilege isolation for rrjp_runtime (which lacks direct UPDATE/DELETE
-- on app.object_keys and app.object_versions) while allowing canonical Rank 6A/6B
-- FOR UPDATE and EXCLUSIVE lock acquisition inside SECURITY DEFINER helpers owned by rrjp_migrator.

CREATE OR REPLACE FUNCTION "app"."stage34_lock_object_key"(
  p_bucket text,
  p_object_key text
)
RETURNS TABLE(
  id uuid,
  status text,
  active_ref_count integer,
  writer_sealed boolean,
  capability_usable_until timestamptz
)
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
BEGIN
  RETURN QUERY
  SELECT
    k."id",
    k."status"::text,
    k."active_ref_count",
    k."writer_sealed",
    k."capability_usable_until"
  FROM "app"."object_keys" k
  WHERE k."bucket" = p_bucket
    AND k."object_key" = p_object_key
  FOR UPDATE;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_lock_object_key_by_id"(
  p_key_id uuid
)
RETURNS TABLE(
  id uuid,
  status text,
  active_ref_count integer,
  writer_sealed boolean,
  capability_usable_until timestamptz
)
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
BEGIN
  RETURN QUERY
  SELECT
    k."id",
    k."status"::text,
    k."active_ref_count",
    k."writer_sealed",
    k."capability_usable_until"
  FROM "app"."object_keys" k
  WHERE k."id" = p_key_id
  FOR UPDATE;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_lock_object_versions_for_key"(
  p_object_key_id uuid
)
RETURNS TABLE(
  id uuid,
  version_id text,
  purge_status text,
  is_delete_marker boolean
)
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
BEGIN
  RETURN QUERY
  SELECT
    v."id",
    v."version_id"::text,
    v."purge_status"::text,
    v."is_delete_marker"
  FROM "app"."object_versions" v
  WHERE v."object_key_id" = p_object_key_id
  ORDER BY v."version_id" ASC
  FOR UPDATE;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_lock_object_versions_by_ids"(
  p_version_ids uuid[]
)
RETURNS TABLE(
  id uuid
)
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
BEGIN
  RETURN QUERY
  SELECT v."id"
  FROM "app"."object_versions" v
  WHERE v."id" = ANY(COALESCE(p_version_ids, ARRAY[]::uuid[]))
  ORDER BY v."bucket" ASC, v."object_key" ASC, v."version_id" ASC
  FOR UPDATE;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "app"."stage34_lock_registry_tables_exclusive"()
RETURNS void
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
BEGIN
  LOCK TABLE "app"."object_keys" IN EXCLUSIVE MODE;
  LOCK TABLE "app"."object_versions" IN EXCLUSIVE MODE;
END;
$$ LANGUAGE plpgsql;

REVOKE ALL ON FUNCTION "app"."stage34_lock_object_key"(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_lock_object_key_by_id"(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_lock_object_versions_for_key"(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_lock_object_versions_by_ids"(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION "app"."stage34_lock_registry_tables_exclusive"() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rrjp_runtime') THEN
    GRANT EXECUTE ON FUNCTION "app"."stage34_lock_object_key"(text, text) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_lock_object_key_by_id"(uuid) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_lock_object_versions_for_key"(uuid) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_lock_object_versions_by_ids"(uuid[]) TO rrjp_runtime;
    GRANT EXECUTE ON FUNCTION "app"."stage34_lock_registry_tables_exclusive"() TO rrjp_runtime;
  END IF;
END;
$$;
