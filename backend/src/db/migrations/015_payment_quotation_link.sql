-- ============================================================================
-- Gargi Pest Controls — Migration 015: payment ⇆ quotation link (V4-P6)
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   node backend/scripts/apply-migration.js src/db/migrations/015_payment_quotation_link.sql
--   (or: psql "$DATABASE_URL" -f backend/src/db/migrations/015_payment_quotation_link.sql)
--
-- BUSINESS RULE (V4-P6 core — closes the quotation → payment → invoice loop):
--   quotation sent → customer accepts → customer pays THE ACCEPTED QUOTATION
--   AMOUNT (server-authoritative) → verified success → exactly one invoice
--
-- Scope (V4-P6 — nothing more):
--   * payments.quotation_id — nullable FK to quotations(id). NULL preserves
--     the existing V3-P3 booking-level TEST payment flow untouched; a
--     quotation-linked payment stores the quotation here so the amount can
--     be traced to the accepted quotation and an invoice can reference the
--     right document. ON DELETE RESTRICT (money records are never silently
--     orphaned — same policy as payments.booking_id, quotations.booking_id,
--     invoices.payment_id).
--   * quotations.pay_token — 43-char URL-safe Base64 (256 bits of CSPRNG
--     entropy, node:crypto randomBytes — the SAME scheme as quotations.
--     public_token (Migration 012) and invoices.customer_token
--     (Migration 013)). It is a SEPARATE credential from public_token: the
--     customer's payment page uses it to view the payable context and start
--     checkout. Minted server-side, UNIQUE (partial index), never derived
--     from any id, never exposing internal ids.
--   * payments.invoice_error — nullable TEXT. A verified paid payment stays
--     PAID even when invoice generation fails; the failure reason is
--     recorded here for admin visibility + retry (V4-P6 Phase 7). A
--     successful generation/retry clears it. No new payment status is
--     introduced — the existing status CHECK and guarded transitions are
--     untouched.
--
-- DESIGN NOTES:
--   * No existing column, constraint or table is modified or dropped. Old
--     migration 009 is NOT touched. Existing booking-level payments keep
--     quotation_id NULL and behave exactly as before.
--   * The quotation lifecycle, its financial CHECKs, and the invoice
--     UNIQUE(payment_id) idempotency are unchanged — this migration only
--     ADDS the columns/indexes the V4-P6 service layer uses.
--   * One open payment order per booking is still enforced by Migration
--     009's partial unique index (uq_payments_booking_pending).
--
-- EXPLICITLY OUT OF SCOPE:
--   * No change to bookings / quotations financials / invoices columns.
--   * No price catalog, no GST, no refunds, no multiple payments per
--     quotation (a quotation with a paid payment refuses further orders).
--
-- IDEMPOTENCE: every statement is re-runnable (IF NOT EXISTS / IF EXISTS)
-- and nothing is dropped or altered destructively. Existing data is never
-- modified.
--
-- Rollback: backend/src/db/migrations/rollback/015_payment_quotation_link.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: payments.quotation_id — the payment ⇆ quotation link.
-- Nullable: booking-level TEST payments (V3-P3 flow) stay NULL.
-- ---------------------------------------------------------------------------
ALTER TABLE payments
    ADD COLUMN IF NOT EXISTS quotation_id BIGINT
    REFERENCES quotations (id)
    ON DELETE RESTRICT;

-- Admin/payment lookups by quotation (e.g. "is this quotation already paid?").
CREATE INDEX IF NOT EXISTS idx_payments_quotation
    ON payments (quotation_id)
    WHERE quotation_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Step 2: payments.invoice_error — admin-visible invoice-generation failure
-- (Phase 7). The payment itself remains PAID; this column records WHY the
-- invoice is missing so the admin can see and retry it.
-- ---------------------------------------------------------------------------
ALTER TABLE payments
    ADD COLUMN IF NOT EXISTS invoice_error TEXT;

-- ---------------------------------------------------------------------------
-- Step 3: quotations.pay_token — the customer payment-page credential
-- (same 256-bit CSPRNG scheme as public_token / customer_token).
-- ---------------------------------------------------------------------------
ALTER TABLE quotations
    ADD COLUMN IF NOT EXISTS pay_token TEXT;

-- Unique + constant-time lookup: no two quotations share a payment token.
CREATE UNIQUE INDEX IF NOT EXISTS uq_quotations_pay_token
    ON quotations (pay_token)
    WHERE pay_token IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_quotations_pay_token
    ON quotations (pay_token)
    WHERE pay_token IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Step 4: assertions — schema shape, or roll back.
-- ---------------------------------------------------------------------------
DO $m15_assert$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'payments'
          AND column_name = 'quotation_id'
    ) THEN
        RAISE EXCEPTION 'ASSERT: payments.quotation_id missing after Migration 015.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'payments'
          AND column_name = 'invoice_error'
    ) THEN
        RAISE EXCEPTION 'ASSERT: payments.invoice_error missing after Migration 015.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'quotations'
          AND column_name = 'pay_token'
    ) THEN
        RAISE EXCEPTION 'ASSERT: quotations.pay_token missing after Migration 015.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.payments'::regclass
          AND contype = 'f'
          AND confrelid = 'public.quotations'::regclass
    ) THEN
        RAISE EXCEPTION 'ASSERT: payments.quotation_id FK missing after Migration 015.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'uq_quotations_pay_token'
    ) THEN
        RAISE EXCEPTION 'ASSERT: unique pay_token index missing after Migration 015.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'idx_payments_quotation'
    ) THEN
        RAISE EXCEPTION 'ASSERT: idx_payments_quotation missing after Migration 015.';
    END IF;
END
$m15_assert$;

COMMIT;
