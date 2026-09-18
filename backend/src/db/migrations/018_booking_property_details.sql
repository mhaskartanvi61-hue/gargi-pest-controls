-- ============================================================================
-- Gargi Pest Controls — Migration 018: booking property details (Phase B+)
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   node backend/scripts/apply-migration.js src/db/migrations/018_booking_property_details.sql
--   (or: psql "$DATABASE_URL" -f backend/src/db/migrations/018_booking_property_details.sql)
--
-- BUSINESS RULE (Phase B extras):
--   The two booking modes (Migration 016) gain optional property detail:
--     * residential (Home / Bungalow)  → property_type, one of
--          '1rk' | '1bhk' | '2bhk' | '3bhk' | 'bungalow' | 'other'
--     * commercial  (Building / Society / School / Company) → units_count,
--          the approximate number of premises / units / covered areas.
--
-- DESIGN NOTES:
--   * Both columns are NULLABLE — existing rows and mode-less/legacy clients
--     keep working with NULLs, and no data is backfilled. Every pre-existing
--     booking continues to load exactly as before.
--   * property_type is intentionally residential-only; commercial premises
--     type is already modelled by bookings.org_type (Migration 016). The
--     application enforces the mode↔field pairing; the CHECK bounds the
--     stored domain so no arbitrary value can ever be persisted.
--   * units_count is bounded 1..10000 at the storage layer as a sanity guard.
--   * No existing column, constraint or table is modified or dropped.
--
-- EXPLICITLY OUT OF SCOPE:
--   * No change to quotations / payments / invoices / service plans.
--   * No pricing, no per-unit amounts.
--
-- IDEMPOTENCE: every statement is re-runnable (IF NOT EXISTS / guarded
-- constraint creation). Existing data is never modified.
--
-- Rollback: backend/src/db/migrations/rollback/018_booking_property_details.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: residential property type + commercial units count (both nullable).
-- ---------------------------------------------------------------------------
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS property_type TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS units_count INT;

DO $m18_property_type_check$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.bookings'::regclass
          AND conname = 'bookings_property_type_check'
    ) THEN
        ALTER TABLE bookings
            ADD CONSTRAINT bookings_property_type_check
            CHECK (property_type IS NULL OR property_type IN (
                '1rk', '1bhk', '2bhk', '3bhk', 'bungalow', 'other'
            ));
    END IF;
END
$m18_property_type_check$;

DO $m18_units_count_check$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.bookings'::regclass
          AND conname = 'bookings_units_count_check'
    ) THEN
        ALTER TABLE bookings
            ADD CONSTRAINT bookings_units_count_check
            CHECK (units_count IS NULL OR (units_count >= 1 AND units_count <= 10000));
    END IF;
END
$m18_units_count_check$;

-- Admin dashboards filter by residential property type / commercial size.
CREATE INDEX IF NOT EXISTS idx_bookings_property_type
    ON bookings (property_type)
    WHERE property_type IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Step 2: assertions — schema shape, or roll back.
-- ---------------------------------------------------------------------------
DO $m18_assert$
DECLARE
    missing_col bigint;
BEGIN
    SELECT count(*) INTO missing_col
    FROM pg_attribute
    WHERE attrelid = 'public.bookings'::regclass
      AND attname IN ('property_type', 'units_count')
      AND NOT attisdropped;
    IF missing_col <> 2 THEN
        RAISE EXCEPTION 'ASSERT: expected 2 new booking columns, found %.', missing_col;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.bookings'::regclass
          AND conname = 'bookings_property_type_check'
    ) THEN
        RAISE EXCEPTION 'ASSERT: bookings_property_type_check missing after Migration 018.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.bookings'::regclass
          AND conname = 'bookings_units_count_check'
    ) THEN
        RAISE EXCEPTION 'ASSERT: bookings_units_count_check missing after Migration 018.';
    END IF;
END
$m18_assert$;

COMMIT;
