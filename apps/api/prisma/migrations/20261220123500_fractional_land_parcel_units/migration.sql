-- Phase 3, Stage 3.2.1.1: Support fractional Aana, Paisa, and Kattha on LandParcel
-- Preserves ropani and bigha as INTEGER while widening aana, paisa, and kattha to DECIMAL(6, 2).

ALTER TABLE "app"."land_parcels"
  DROP CONSTRAINT "chk_land_parcels_measurement_matrix";

ALTER TABLE "app"."land_parcels"
  ALTER COLUMN "aana" TYPE DECIMAL(6,2) USING "aana"::DECIMAL(6,2),
  ALTER COLUMN "paisa" TYPE DECIMAL(6,2) USING "paisa"::DECIMAL(6,2),
  ALTER COLUMN "kattha" TYPE DECIMAL(6,2) USING "kattha"::DECIMAL(6,2);

ALTER TABLE "app"."land_parcels"
  ADD CONSTRAINT "chk_land_parcels_measurement_matrix"
  CHECK (
    (
      "measurement_system" = 'ROPANI_SYSTEM'
      AND "ropani" IS NOT NULL AND "ropani" >= 0
      AND "aana" IS NOT NULL AND "aana" >= 0 AND "aana" < 16
      AND "paisa" IS NOT NULL AND "paisa" >= 0 AND "paisa" < 4
      AND "daam" IS NOT NULL AND "daam" >= 0 AND "daam" < 4
      AND ("ropani" * 256 + "aana" * 16 + "paisa" * 4 + "daam") > 0
      AND "bigha" IS NULL AND "kattha" IS NULL AND "dhur" IS NULL AND "entered_area_value" IS NULL
    )
    OR (
      "measurement_system" = 'BIGHA_SYSTEM'
      AND "bigha" IS NOT NULL AND "bigha" >= 0
      AND "kattha" IS NOT NULL AND "kattha" >= 0 AND "kattha" < 20
      AND "dhur" IS NOT NULL AND "dhur" >= 0 AND "dhur" < 20
      AND ("bigha" * 400 + "kattha" * 20 + "dhur") > 0
      AND "ropani" IS NULL AND "aana" IS NULL AND "paisa" IS NULL AND "daam" IS NULL AND "entered_area_value" IS NULL
    )
    OR (
      "measurement_system" IN ('SQ_FT', 'SQ_METER')
      AND "entered_area_value" IS NOT NULL AND "entered_area_value" > 0
      AND "ropani" IS NULL AND "aana" IS NULL AND "paisa" IS NULL AND "daam" IS NULL
      AND "bigha" IS NULL AND "kattha" IS NULL AND "dhur" IS NULL
    )
  );
