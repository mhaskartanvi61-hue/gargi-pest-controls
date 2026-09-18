-- ============================================================================
-- Gargi Pest Controls — Rollback Migration 017: quotation reminders (G4)
-- Reverses: backend/src/db/migrations/017_quotation_reminders.sql
--
-- Removes the quotation anchor from the reminder ledger and restores the
-- occurrence-only shape from Migration 014. The rollback REFUSES to run while
-- quotation reminder rows exist (restoring occurrence_id NOT NULL would not
-- preserve them), following the safety convention of the other rollbacks.
--
-- IDEMPOTENT (IF EXISTS everywhere). Re-apply after rollback:
--   backend/src/db/migrations/017_quotation_reminders.sql
-- ============================================================================

BEGIN;

-- Safety valve: refuse to silently destroy quotation reminder history.
DO $m17_rollback_guard$
DECLARE
    quotation_rows bigint;
BEGIN
    SELECT count(*) INTO quotation_rows
    FROM service_reminders WHERE quotation_id IS NOT NULL;
    IF quotation_rows > 0 THEN
        RAISE EXCEPTION 'GUARD: % quotation reminders exist. Rolling back 017 would discard them — inspect first.', quotation_rows;
    END IF;
END
$m17_rollback_guard$;

DROP INDEX IF EXISTS idx_service_reminders_quotation;
DROP INDEX IF EXISTS uq_service_reminders_quotation_window;

ALTER TABLE service_reminders DROP CONSTRAINT IF EXISTS service_reminders_anchor_check;
ALTER TABLE service_reminders DROP CONSTRAINT IF EXISTS service_reminders_reminder_type_check;

-- Restore the Migration 014 reminder-type domain.
ALTER TABLE service_reminders
    ADD CONSTRAINT service_reminders_reminder_type_check
    CHECK (reminder_type IN (
        'SERVICE_UPCOMING',
        'SERVICE_DUE',
        'SERVICE_OVERDUE',
        'PLAN_EXPIRING',
        'PLAN_RENEWAL'
    ));

ALTER TABLE service_reminders DROP COLUMN IF EXISTS quotation_id;

ALTER TABLE service_reminders ALTER COLUMN occurrence_id SET NOT NULL;

-- Restore the Migration 014 notifications.type domain.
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
        'PAYMENT_FAILED',
        'QUOTE_SENT',
        'QUOTE_ACCEPTED',
        'QUOTE_REJECTED',
        'QUOTE_EXPIRED',
        'INVOICE_GENERATED',
        'SERVICE_UPCOMING',
        'SERVICE_DUE',
        'SERVICE_OVERDUE',
        'PLAN_EXPIRING',
        'PLAN_RENEWAL'
    ));

DO $m17_rollback_assert$
BEGIN
    IF to_regclass('public.service_reminders') IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'service_reminders'
              AND column_name = 'quotation_id'
        ) THEN
            RAISE EXCEPTION 'ASSERT: service_reminders.quotation_id still present after rollback 017.';
        END IF;
    END IF;
END
$m17_rollback_assert$;

COMMIT;
