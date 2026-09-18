-- ============================================================================
-- Gargi Pest Controls — Migration 017: quotation reminders (Phase G4)
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   node backend/scripts/apply-migration.js src/db/migrations/017_quotation_reminders.sql
--   (or: psql "$DATABASE_URL" -f backend/src/db/migrations/017_quotation_reminders.sql)
--
-- BUSINESS RULE (Phase G4):
--   The reminder sweep must cover QUOTATIONS as well as service occurrences:
--     * a SENT quotation still awaiting a customer response (pending);
--     * an ACCEPTED quotation with no paid payment (unpaid).
--   Reminders stay IDEMPOTENT: running the sweep twice never enqueues a
--   duplicate notification for the same (document, window).
--
-- DESIGN (chosen: EXTEND the existing service_reminders ledger):
--   * service_reminders.occurrence_id becomes NULLABLE — quotation reminders
--     have no occurrence; occurrence/plan reminders keep it set.
--   * service_reminders.quotation_id (nullable FK → quotations, ON DELETE
--     CASCADE) anchors quotation reminders.
--   * A named anchor CHECK guarantees exactly one anchor per row:
--       (occurrence_id IS NOT NULL) <> (quotation_id IS NOT NULL).
--     Every pre-existing row has an occurrence and no quotation → satisfied.
--   * The (occurrence_id, reminder_type, reminder_date) UNIQUE window is
--     unchanged, so occurrence/plan idempotency is untouched.
--   * A PARTIAL UNIQUE index (quotation_id, reminder_type, reminder_date)
--     WHERE quotation_id IS NOT NULL gives quotation reminders the SAME
--     idempotency guarantee (NULLs in the occurrence window do not conflict,
--     so a dedicated partial window is required).
--   * reminder_type CHECK is widened with the two quotation events, and the
--     notifications.type CHECK is widened to match (same widening pattern as
--     Migrations 010/011/013/014). No second notification system.
--
-- EXPLICITLY OUT OF SCOPE:
--   * No quotation/payment/invoice column is changed. No new table.
--   * No automatic transitions — the sweep only records/enqueues reminders.
--
-- IDEMPOTENCE: every statement is re-runnable (IF EXISTS / guarded constraint
-- creation) and nothing is dropped destructively except the two CHECK
-- constraints being replaced with widened equivalents.
--
-- Rollback: backend/src/db/migrations/rollback/017_quotation_reminders.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: service_reminders.occurrence_id becomes optional (quotation rows
-- have no occurrence) and the quotation anchor column is added.
-- ---------------------------------------------------------------------------
ALTER TABLE service_reminders ALTER COLUMN occurrence_id DROP NOT NULL;

ALTER TABLE service_reminders
    ADD COLUMN IF NOT EXISTS quotation_id BIGINT
    REFERENCES quotations (id) ON DELETE CASCADE;

-- ---------------------------------------------------------------------------
-- Step 2: widen reminder_type with the quotation reminder events.
-- ---------------------------------------------------------------------------
ALTER TABLE service_reminders DROP CONSTRAINT IF EXISTS service_reminders_reminder_type_check;

ALTER TABLE service_reminders
    ADD CONSTRAINT service_reminders_reminder_type_check
    CHECK (reminder_type IN (
        'SERVICE_UPCOMING',
        'SERVICE_DUE',
        'SERVICE_OVERDUE',
        'PLAN_EXPIRING',
        'PLAN_RENEWAL',
        'QUOTE_REMINDER',
        'QUOTE_PAYMENT_REMINDER'
    ));

-- ---------------------------------------------------------------------------
-- Step 3: exactly one anchor per reminder row (occurrence XOR quotation).
-- ---------------------------------------------------------------------------
DO $m17_anchor_check$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.service_reminders'::regclass
          AND conname = 'service_reminders_anchor_check'
    ) THEN
        ALTER TABLE service_reminders
            ADD CONSTRAINT service_reminders_anchor_check
            CHECK ((occurrence_id IS NOT NULL) <> (quotation_id IS NOT NULL));
    END IF;
END
$m17_anchor_check$;

-- ---------------------------------------------------------------------------
-- Step 4: idempotent quotation window + lookup index.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_service_reminders_quotation_window
    ON service_reminders (quotation_id, reminder_type, reminder_date)
    WHERE quotation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_service_reminders_quotation
    ON service_reminders (quotation_id)
    WHERE quotation_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Step 5: widen notifications.type with the quotation reminder events.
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
        'INVOICE_GENERATED',
        'SERVICE_UPCOMING',
        'SERVICE_DUE',
        'SERVICE_OVERDUE',
        'PLAN_EXPIRING',
        'PLAN_RENEWAL',
        'QUOTE_REMINDER',
        'QUOTE_PAYMENT_REMINDER'
    ));

-- ---------------------------------------------------------------------------
-- Step 6: assertions — schema shape, or roll back.
-- ---------------------------------------------------------------------------
DO $m17_assert$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'service_reminders'
          AND column_name = 'quotation_id'
    ) THEN
        RAISE EXCEPTION 'ASSERT: service_reminders.quotation_id missing after Migration 017.';
    END IF;

    -- occurrence_id must now be nullable.
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'service_reminders'
          AND column_name = 'occurrence_id'
          AND is_nullable = 'NO'
    ) THEN
        RAISE EXCEPTION 'ASSERT: service_reminders.occurrence_id is still NOT NULL after Migration 017.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'uq_service_reminders_quotation_window'
    ) THEN
        RAISE EXCEPTION 'ASSERT: quotation reminder unique window missing after Migration 017.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.service_reminders'::regclass
          AND conname = 'service_reminders_anchor_check'
    ) THEN
        RAISE EXCEPTION 'ASSERT: service_reminders anchor CHECK missing after Migration 017.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.notifications'::regclass
          AND conname = 'notifications_type_check'
          AND pg_get_constraintdef(oid) LIKE '%QUOTE_REMINDER%'
    ) THEN
        RAISE EXCEPTION 'ASSERT: notifications_type_check missing quotation reminder events after Migration 017.';
    END IF;
END
$m17_assert$;

COMMIT;
