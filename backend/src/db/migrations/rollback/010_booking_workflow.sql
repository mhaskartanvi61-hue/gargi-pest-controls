-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 010 (booking workflow)
--
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/010_booking_workflow.sql
--
-- Removes: the six workflow columns (confirmed_date, confirmed_time,
-- admin_notes, assigned_to, service_started_at, service_completed_at), the
-- idx_bookings_status_confirmed index, and restores the original V3 CHECK
-- constraints (bookings.status 4-value, notifications.type 6-value).
-- Existing rows are preserved (only the added columns are dropped).
-- Never touches: payments, admins, customers, customer_addresses, services.
-- ============================================================================

BEGIN;

ALTER TABLE bookings DROP COLUMN IF EXISTS confirmed_date;
ALTER TABLE bookings DROP COLUMN IF EXISTS confirmed_time;
ALTER TABLE bookings DROP COLUMN IF EXISTS admin_notes;
ALTER TABLE bookings DROP COLUMN IF EXISTS assigned_to;
ALTER TABLE bookings DROP COLUMN IF EXISTS service_started_at;
ALTER TABLE bookings DROP COLUMN IF EXISTS service_completed_at;

DROP INDEX IF EXISTS idx_bookings_status_confirmed;

-- Restore the V3 status domain.
ALTER TABLE bookings DROP CONSTRAINT IF NOT EXISTS bookings_status_check;
ALTER TABLE bookings
    ADD CONSTRAINT bookings_status_check
    CHECK (status IN ('pending', 'confirmed', 'completed', 'cancelled'));

-- Restore the V3 notification event types.
ALTER TABLE notifications DROP CONSTRAINT IF NOT EXISTS notifications_type_check;
ALTER TABLE notifications
    ADD CONSTRAINT notifications_type_check
    CHECK (type IN (
        'BOOKING_CREATED',
        'BOOKING_CONFIRMED',
        'BOOKING_COMPLETED',
        'BOOKING_CANCELLED',
        'PAYMENT_SUCCESS',
        'PAYMENT_FAILED'
    ));

COMMIT;