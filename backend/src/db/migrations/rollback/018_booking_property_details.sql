-- ============================================================================
-- Gargi Pest Controls — Rollback Migration 018: booking property details
-- Reverses: backend/src/db/migrations/018_booking_property_details.sql
--
-- Drops bookings.property_type + bookings.units_count. Existing property
-- detail DATA cannot be preserved (the columns are being removed), so the
-- rollback REFUSES to run while any such data exists — the same safety
-- convention as rollback 016.
--
-- IDEMPOTENT (IF EXISTS everywhere). Re-apply after rollback:
--   backend/src/db/migrations/018_booking_property_details.sql
-- ============================================================================

BEGIN;

-- Safety valve: refuse to silently destroy captured property detail.
DO $m18_rollback_guard$
DECLARE
    detail_rows bigint;
BEGIN
    SELECT count(*) INTO detail_rows
    FROM bookings
    WHERE property_type IS NOT NULL OR units_count IS NOT NULL;
    IF detail_rows > 0 THEN
        RAISE EXCEPTION 'GUARD: % bookings carry property detail. Dropping these columns would discard it — inspect first.', detail_rows;
    END IF;
END
$m18_rollback_guard$;

DROP INDEX IF EXISTS idx_bookings_property_type;

ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_units_count_check;
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_property_type_check;

ALTER TABLE bookings DROP COLUMN IF EXISTS units_count;
ALTER TABLE bookings DROP COLUMN IF EXISTS property_type;

COMMIT;
