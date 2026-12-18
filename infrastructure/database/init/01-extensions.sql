-- 01-extensions.sql
-- Enables core spatial and cryptographic extensions for Rishi Ram Janta Property.
-- Note: Docker's /docker-entrypoint-initdb.d scripts only run on initial volume creation.

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
