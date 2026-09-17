-- ============================================================================
-- Gargi Pest Controls — Rollback Migration 012: customer quotation access
-- (V4-P3). Reverses 012_quotation_public_access.sql.
--
-- Safe to re-run (IF EXISTS everywhere). Removes ONLY the columns/indexes
-- added by Migration 012 — no other schema or data is touched. Existing
-- quotation rows and all V4-P2 behavior remain intact (the public token
-- capability is removed; quotations keep working for admins exactly as
-- before V4-P3).
-- ============================================================================

BEGIN;

DROP INDEX IF EXISTS idx_quotations_public_token;
DROP INDEX IF EXISTS uq_quotations_public_token;

ALTER TABLE quotations DROP COLUMN IF EXISTS public_token_sent_at;
ALTER TABLE quotations DROP COLUMN IF EXISTS public_token;

DO $m12r_assert$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'quotations'
          AND column_name = 'public_token'
    ) THEN
        RAISE EXCEPTION 'ASSERT: quotations.public_token still present after rollback 012.';
    END IF;
END
$m12r_assert$;

COMMIT;
