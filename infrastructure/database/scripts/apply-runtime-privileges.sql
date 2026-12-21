-- Idempotent Stage 3.4 PostgreSQL privilege separation script
-- Run as superuser (rrjp_app) against disposable or newly prepared Stage 3.4 databases.
-- Preserves PostGIS objects in schema public untouched while assigning schema app ownership to rrjp_migrator
-- and enforcing least-privilege access on rrjp_runtime.

DO $$
DECLARE
  rec RECORD;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rrjp_migrator') THEN
    RAISE EXCEPTION 'Role rrjp_migrator does not exist.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rrjp_runtime') THEN
    RAISE EXCEPTION 'Role rrjp_runtime does not exist.';
  END IF;

  -- 1. Schema ownership & DDL rights
  EXECUTE 'ALTER SCHEMA app OWNER TO rrjp_migrator';
  EXECUTE 'GRANT USAGE, CREATE ON SCHEMA app TO rrjp_migrator';
  EXECUTE 'REVOKE ALL ON SCHEMA app FROM PUBLIC';
  EXECUTE 'GRANT USAGE ON SCHEMA app TO rrjp_runtime';

  EXECUTE 'GRANT USAGE ON SCHEMA public TO rrjp_migrator, rrjp_runtime';
  EXECUTE 'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO rrjp_migrator, rrjp_runtime';
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'spatial_ref_sys'
  ) THEN
    EXECUTE 'GRANT SELECT ON public.spatial_ref_sys TO rrjp_migrator, rrjp_runtime';
  END IF;

  -- 2. Transfer app object ownership cleanly to rrjp_migrator
  FOR rec IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'app'
  LOOP
    EXECUTE format('ALTER TABLE app.%I OWNER TO rrjp_migrator', rec.tablename);
  END LOOP;

  FOR rec IN
    SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema = 'app'
  LOOP
    EXECUTE format('ALTER SEQUENCE app.%I OWNER TO rrjp_migrator', rec.sequence_name);
  END LOOP;

  FOR rec IN
    SELECT t.typname
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'app' AND t.typtype = 'e'
  LOOP
    EXECUTE format('ALTER TYPE app.%I OWNER TO rrjp_migrator', rec.typname);
  END LOOP;

  FOR rec IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'app'
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO rrjp_migrator', rec.sig);
  END LOOP;

  -- Note: public._prisma_migrations owned/writable by rrjp_migrator if present
  IF EXISTS (
    SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = '_prisma_migrations'
  ) THEN
    EXECUTE 'ALTER TABLE public._prisma_migrations OWNER TO rrjp_migrator';
    EXECUTE 'REVOKE ALL ON TABLE public._prisma_migrations FROM rrjp_runtime';
  END IF;

  -- 3. Default runtime table privileges in app
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO rrjp_migrator';
  EXECUTE 'GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA app TO rrjp_migrator';

  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO rrjp_runtime';
  EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO rrjp_runtime';

  -- 4. Strictly lock down registry and append-only audit/history tables for rrjp_runtime
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'app' AND tablename = 'object_keys') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON TABLE app.object_keys FROM rrjp_runtime';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'app' AND tablename = 'object_versions') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON TABLE app.object_versions FROM rrjp_runtime';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'app' AND tablename = 'audit_logs') THEN
    EXECUTE 'REVOKE UPDATE, DELETE ON TABLE app.audit_logs FROM rrjp_runtime';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'app' AND tablename = 'security_events') THEN
    EXECUTE 'REVOKE UPDATE, DELETE ON TABLE app.security_events FROM rrjp_runtime';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'app' AND tablename = 'property_status_history') THEN
    EXECUTE 'REVOKE UPDATE, DELETE ON TABLE app.property_status_history FROM rrjp_runtime';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'app' AND tablename = 'offer_negotiation_logs') THEN
    EXECUTE 'REVOKE UPDATE, DELETE ON TABLE app.offer_negotiation_logs FROM rrjp_runtime';
  END IF;
END $$;
