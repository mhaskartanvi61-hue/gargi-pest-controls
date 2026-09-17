-- ============================================================================
-- Gargi Pest Controls — Rollback Migration 016: booking modes (V4-PB)
-- Reverses: backend/src/db/migrations/016_booking_modes.sql
--
-- Drops the booking-mode columns and their constraints/index. Existing
-- commercial-mode DATA cannot be preserved (the columns are being removed);
-- the roll-back script therefore refuses to run while commercial rows exist
-- unless explicitly overridden, following the safety convention of the
-- other rollback scripts (inspect before destroying information).
--
-- The script is IDEMPOTENT (IF EXISTS everywhere) and never touches any
-- table other than bookings.
--
-- Re-apply after rollback: backend/src/db/migrations/016_booking_modes.sql
-- ============================================================================

BEGIN;

-- Safety valve: refuse to silently drop commercial information.
-- Override deliberately (and knowingly) by commenting out this block.
DO $m16_rollback_guard$
DECLARE
    commercial_rows bigint;
BEGIN
    SELECT count(*) INTO commercial_rows FROM bookings WHERE booking_mode = 'commercial';
    IF commercial_rows > 0 THEN
        RAISE EXCEPTION 'GUARD: % commercial bookings exist. Dropping booking_mode would destroy this information — inspect before rolling back.', commercial_rows;
    END IF;
END
$m16_rollback_guard$;

DROP INDEX IF EXISTS idx_bookings_booking_mode;

ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_org_type_check;
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_booking_mode_check;

ALTER TABLE bookings DROP COLUMN IF EXISTS org_type;
ALTER TABLE bookings DROP COLUMN IF EXISTS org_contact_name;
ALTER TABLE bookings DROP COLUMN IF EXISTS org_name;
ALTER TABLE bookings DROP COLUMN IF EXISTS booking_mode;

COMMIT;
