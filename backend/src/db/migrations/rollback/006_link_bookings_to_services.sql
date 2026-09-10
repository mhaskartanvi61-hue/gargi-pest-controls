-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 006 (link bookings to services)
-- V2 Service Catalog Foundation
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (only if Migration 006 must be reversed):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/006_link_bookings_to_services.sql
--
-- Removes ONLY the schema objects created by Migration 006:
--   * idx_bookings_service         (index)
--   * bookings_service_id_fkey     (FK on bookings.service_id)
--   * bookings.service_id          (column; dropping it also removes the FK's
--                                   dependency — but the FK is dropped first,
--                                   explicitly, non-cascading)
--
-- WHAT THIS ROLLBACK DELIBERATELY DOES NOT DO:
--   * It does NOT touch bookings.service or its V1 CHECK constraint
--     (bookings_service_check) — the legacy field must survive rollback.
--   * It does NOT delete bookings or services rows, does NOT drop the
--     services table, does NOT modify customers / customer_addresses or any
--     object from Migrations 001-005.
--   * It does NOT use DROP ... CASCADE anywhere. Plain DROP statements will
--     fail loudly if an unexpected dependent object exists (e.g. a view or a
--     later-migration object hanging off service_id); in that case inspect
--     manually — do not force this rollback.
--   * It does NOT delete or modify booking rows beyond removing the M6
--     column: all V1 snapshot fields, customer_id and address_id remain.
--
-- Idempotence note: IF EXISTS guards make this script safe to re-run; a
-- second run is a harmless no-op.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- SAFETY GUARD: services must still exist with its 9 catalog rows after the
-- rollback, i.e. this script must never run against a database where
-- Migration 005's catalog was already removed by something else. Refusing
-- here protects against running the rollback in a wrong-state database.
-- ---------------------------------------------------------------------------
DO $m6_rollback_guard$
BEGIN
    IF to_regclass('public.services') IS NULL THEN
        RAISE EXCEPTION 'ROLLBACK GUARD: services table does not exist — wrong database state for this rollback. Inspect manually.';
    END IF;
    IF (SELECT count(*) FROM services) <> 9 THEN
        RAISE EXCEPTION 'ROLLBACK GUARD: services must have exactly 9 rows before/after this rollback — found %. Inspect manually.', (SELECT count(*) FROM services);
    END IF;
END
$m6_rollback_guard$;

-- ---------------------------------------------------------------------------
-- Step 1: drop the M6 index.
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS idx_bookings_service;

-- ---------------------------------------------------------------------------
-- Step 2: drop the M6 FK (explicitly, before the column).
-- ---------------------------------------------------------------------------
ALTER TABLE bookings
    DROP CONSTRAINT IF EXISTS bookings_service_id_fkey;

-- ---------------------------------------------------------------------------
-- Step 3: drop the M6 column (plain DROP COLUMN — no CASCADE; any unexpected
-- dependent object will raise an error and roll the transaction back).
-- ---------------------------------------------------------------------------
ALTER TABLE bookings
    DROP COLUMN IF EXISTS service_id;

COMMIT;
