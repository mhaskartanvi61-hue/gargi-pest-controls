-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 005 (create services catalog)
-- V2 Service Catalog Foundation
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (only if Migration 005 must be reversed):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/005_create_services.sql
--
-- Removes ONLY the objects created by Migration 005:
--   * idx_services_active   (index)
--   * services              (table; dropping it also removes services_pkey,
--                            uq_services_code, uq_services_name and the
--                            table's BIGSERIAL sequence services_id_seq)
--
-- WHAT THIS ROLLBACK DELIBERATELY DOES NOT DO:
--   * It does NOT touch bookings, customers, customer_addresses, or any
--     object from Migrations 001-004. Migration 005 created no foreign key
--     from bookings to services (bookings.service_id intentionally does not
--     exist yet), so dropping the catalog has no dependents from the
--     booking side.
--   * It does NOT use DROP ... CASCADE. The plain DROP INDEX / DROP TABLE
--     below will fail loudly if any unexpected dependent object exists
--     (e.g. a later migration already added bookings.service_id with an FK,
--     a view, or a trigger on services). In that case inspect manually —
--     do not force this rollback.
--   * It does NOT delete or modify booking rows: the legacy
--     bookings.service TEXT field and its 13 existing values are untouched.
--
-- Idempotence note: IF EXISTS guards make this script safe to re-run; a
-- second run is a harmless no-op.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- SAFETY GUARD: refuse to run if bookings.service_id exists. That would mean
-- a later migration already linked bookings to this catalog, and dropping
-- services now would be destructive to dependent objects.
-- ---------------------------------------------------------------------------
DO $m5_rollback_guard$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.bookings'::regclass
          AND attname = 'service_id'
          AND NOT attisdropped
    ) THEN
        RAISE EXCEPTION 'ROLLBACK GUARD: bookings.service_id exists — a later migration already linked bookings to services. This rollback of Migration 005 alone would be unsafe; inspect manually.';
    END IF;
END
$m5_rollback_guard$;

-- ---------------------------------------------------------------------------
-- Step 1: drop the catalog's only secondary index.
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS idx_services_active;

-- ---------------------------------------------------------------------------
-- Step 2: drop the services table (plain DROP — any unexpected dependent
-- object will raise an error and roll the whole transaction back instead of
-- being silently destroyed by CASCADE).
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS services;

COMMIT;
