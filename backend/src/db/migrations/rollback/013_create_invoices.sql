-- ============================================================================
-- Gargi Pest Controls — Rollback Migration 013: invoices / payment receipts
-- (V4-P4) — reverses 013_create_invoices.sql completely.
--
-- Order matters: drop the widened notifications CHECK FIRST (so any
-- INVOICE_GENERATED rows are gone before the table that references their
-- semantics disappears), then the indexes, then the table, then the sequence.
--
-- Applied MANUALLY:
--   node backend/scripts/apply-migration.js src/db/migrations/rollback/013_create_invoices.sql
--
-- Re-applying 013 after this rollback is always safe (013 is idempotent).
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: restore the notifications.type CHECK to its Migration 011 shape
-- (drops the INVOICE_GENERATED widening).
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
        'QUOTE_EXPIRED'
    ));

-- ---------------------------------------------------------------------------
-- Step 2: drop invoices indexes + table.
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS idx_invoices_customer_token;
DROP INDEX IF EXISTS uq_invoices_customer_token;
DROP INDEX IF EXISTS idx_invoices_quotation;
DROP INDEX IF EXISTS idx_invoices_booking;
DROP INDEX IF EXISTS uq_invoices_payment;

DROP TABLE IF EXISTS invoices;

-- ---------------------------------------------------------------------------
-- Step 3: drop the invoice number sequence.
-- ---------------------------------------------------------------------------
DROP SEQUENCE IF EXISTS invoice_number_seq;

-- ---------------------------------------------------------------------------
-- Step 4: assertions — everything is gone, or roll back.
-- ---------------------------------------------------------------------------
DO $m13_rollback_assert$
BEGIN
    IF to_regclass('public.invoices') IS NOT NULL THEN
        RAISE EXCEPTION 'ASSERT: invoices table still present after rollback 013.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_class
        WHERE relname = 'invoice_number_seq' AND relkind = 'S'
    ) THEN
        RAISE EXCEPTION 'ASSERT: invoice_number_seq still present after rollback 013.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.notifications'::regclass
          AND conname = 'notifications_type_check'
          AND pg_get_constraintdef(oid) LIKE '%INVOICE_GENERATED%'
    ) THEN
        RAISE EXCEPTION 'ASSERT: notifications_type_check still contains INVOICE_GENERATED after rollback 013.';
    END IF;
END
$m13_rollback_assert$;

COMMIT;
