-- ============================================================================
-- Gargi Pest Controls — Rollback Migration 015: payment ⇆ quotation link
-- (V4-P6) — reverses 015_payment_quotation_link.sql completely.
--
-- Applied MANUALLY:
--   node backend/scripts/apply-migration.js src/db/migrations/rollback/015_payment_quotation_link.sql
--
-- Order: drop indexes first, then the columns. No table is dropped and no
-- existing column is removed. Re-applying 015 after this rollback is always
-- safe (015 is idempotent).
--
-- NOTE: dropping payments.quotation_id removes the payment ⇆ quotation link;
-- any rows that carried a link are permanently disconnected. Roll back only
-- if the V4-P6 feature must be removed entirely.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: drop the indexes added by 015.
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS idx_quotations_pay_token;
DROP INDEX IF EXISTS uq_quotations_pay_token;
DROP INDEX IF EXISTS idx_payments_quotation;

-- ---------------------------------------------------------------------------
-- Step 2: drop the columns added by 015 (no-op for columns already absent).
-- ---------------------------------------------------------------------------
ALTER TABLE quotations
    DROP COLUMN IF EXISTS pay_token;

ALTER TABLE payments
    DROP COLUMN IF EXISTS invoice_error;

ALTER TABLE payments
    DROP COLUMN IF EXISTS quotation_id;

-- ---------------------------------------------------------------------------
-- Step 3: assertions — everything is gone, or roll back.
-- ---------------------------------------------------------------------------
DO $m15_rollback_assert$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'payments'
          AND column_name IN ('quotation_id', 'invoice_error')
    ) THEN
        RAISE EXCEPTION 'ASSERT: payments 015 columns still present after rollback 015.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'quotations'
          AND column_name = 'pay_token'
    ) THEN
        RAISE EXCEPTION 'ASSERT: quotations.pay_token still present after rollback 015.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname IN ('uq_quotations_pay_token', 'idx_quotations_pay_token', 'idx_payments_quotation')
    ) THEN
        RAISE EXCEPTION 'ASSERT: 015 indexes still present after rollback 015.';
    END IF;
END
$m15_rollback_assert$;

COMMIT;
