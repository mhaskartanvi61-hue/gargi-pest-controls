-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 011 (create quotations)
--
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/011_create_quotations.sql
--
-- Removes ONLY the objects created by Migration 011:
--   * idx_quotation_items_quotation, idx_quotations_status_created,
--     idx_quotations_booking, uq_quotations_number (indexes)
--   * quotation_items, quotations (tables — quotation_items first: it
--     references quotations)
--   * quotation_number_seq (sequence)
--   * restores the notifications.type CHECK to the V4-P1 domain (drops the
--     quotation event types added by 011). Notification ROWS with quotation
--     types would violate the restored CHECK, so rows created after 011 must
--     not exist — verify before running this rollback on a used system.
--
-- WARNING: destructive to quotation data by definition (rollback). Existing
-- bookings/payments/notifications are NOT touched. quotations.booking_id is
-- ON DELETE RESTRICT from the other side, so bookings are safe.
--
-- Run only if Migration 011 must be reversed.
-- ============================================================================

BEGIN;

-- Restore the notifications.type CHECK to the V4-P1 domain first (011
-- widened it; the rollback reverses that widening).
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
    ADD CONSTRAINT notifications_type_check
    CHECK (type IN (
        'BOOKING_CREATED',
        'BOOKING_CONFIRMED',
        'BOOKING_ASSIGNED',
        'BOOKING_IN_PROGRESS',
        'BOOKING_COMPLETED',
        'BOOKING_CANCELLED',
        'PAYMENT_SUCCESS',
        'PAYMENT_FAILED'
    ));

DROP INDEX IF EXISTS idx_quotation_items_quotation;
DROP TABLE IF EXISTS quotation_items;

DROP INDEX IF EXISTS uq_quotations_number;
DROP INDEX IF EXISTS idx_quotations_status_created;
DROP INDEX IF EXISTS idx_quotations_booking;
DROP TABLE IF EXISTS quotations;

DROP SEQUENCE IF EXISTS quotation_number_seq;

COMMIT;
