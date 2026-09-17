-- ============================================================================
-- Gargi Pest Controls — Rollback Migration 014: recurring service plans
-- (V4-P5) — reverses 014_service_plans.sql completely.
--
-- Order: restore the narrower notifications CHECK first (removing the
-- reminder-event widening), then drop tables (reminders first — it references
-- occurrences — then occurrences, then plans), then the sequence.
--
-- Applied MANUALLY:
--   node backend/scripts/apply-migration.js src/db/migrations/rollback/014_service_plans.sql
--
-- Re-applying 014 after this rollback is always safe (014 is idempotent).
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: restore the notifications.type CHECK to its Migration 013 shape
-- (drops the V4-P5 reminder-event widening).
-- ---------------------------------------------------------------------------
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
        'INVOICE_GENERATED'
    ));

-- ---------------------------------------------------------------------------
-- Step 2: drop the V4-P5 tables (children before parents).
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS idx_service_reminders_booking;
DROP INDEX IF EXISTS idx_service_reminders_due;
DROP TABLE IF EXISTS service_reminders;

DROP INDEX IF EXISTS idx_service_occurrences_status;
DROP INDEX IF EXISTS idx_service_occurrences_plan;
DROP TABLE IF EXISTS service_occurrences;

DROP INDEX IF EXISTS idx_service_plans_status;
DROP INDEX IF EXISTS idx_service_plans_booking;
DROP TABLE IF EXISTS service_plans;

-- ---------------------------------------------------------------------------
-- Step 3: drop the plan number sequence.
-- ---------------------------------------------------------------------------
DROP SEQUENCE IF EXISTS service_plan_number_seq;

-- ---------------------------------------------------------------------------
-- Step 4: assertions — everything is gone, or roll back.
-- ---------------------------------------------------------------------------
DO $m14_rollback_assert$
BEGIN
    IF to_regclass('public.service_plans') IS NOT NULL THEN
        RAISE EXCEPTION 'ASSERT: service_plans still present after rollback 014.';
    END IF;
    IF to_regclass('public.service_occurrences') IS NOT NULL THEN
        RAISE EXCEPTION 'ASSERT: service_occurrences still present after rollback 014.';
    END IF;
    IF to_regclass('public.service_reminders') IS NOT NULL THEN
        RAISE EXCEPTION 'ASSERT: service_reminders still present after rollback 014.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_class
        WHERE relname = 'service_plan_number_seq' AND relkind = 'S'
    ) THEN
        RAISE EXCEPTION 'ASSERT: service_plan_number_seq still present after rollback 014.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.notifications'::regclass
          AND conname = 'notifications_type_check'
          AND pg_get_constraintdef(oid) LIKE '%SERVICE_UPCOMING%'
    ) THEN
        RAISE EXCEPTION 'ASSERT: notifications_type_check still contains reminder events after rollback 014.';
    END IF;
END
$m14_rollback_assert$;

COMMIT;
