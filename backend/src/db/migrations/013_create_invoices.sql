-- ============================================================================
-- Gargi Pest Controls — Migration 013: invoices / payment receipts (V4-P4)
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   node backend/scripts/apply-migration.js src/db/migrations/013_create_invoices.sql
--   (or: psql "$DATABASE_URL" -f backend/src/db/migrations/013_create_invoices.sql)
--
-- BUSINESS RULE (V4-P4 core):
--   quotation accepted  →  payment initiated  →  payment SUCCESS (verified)
--        →  invoice/receipt generated (paid)
--   Quotation acceptance NEVER creates an invoice. Only a VERIFIED
--   successful payment does, and it produces EXACTLY ONE invoice.
--
-- Design (extends — never duplicates — the V3-P3 payment architecture):
--   * One invoice per payment row: UNIQUE (payment_id) makes repeated
--     payment-success/webhook events structurally unable to create
--     duplicate invoices (the service is also idempotent; the database
--     constraint is the final authority).
--   * payment_id → payments(id) ON DELETE RESTRICT: an invoice is a money
--     record and must never be silently orphaned (same policy as
--     payments.booking_id and quotations.booking_id).
--   * quotation_id / booking_id are denormalized COPIES of the payment's
--     relationships, filled by the server from the payment row. They exist
--     for print views and admin queries; the payment row remains the
--     source of truth for "was this paid". Both are ON DELETE RESTRICT.
--   * invoice_number: server-side BIGINT sequence (INV-000001 format),
--     UNIQUE constraint is the guarantee — never derived from customer
--     data, never client-supplied.
--   * Amounts are INTEGER paise copied server-side from the verified
--     payment (amount_paise) and the linked quotation's financials
--     (subtotal/discount/tax) when a quotation exists. The client can
--     never dictate any amount.
--   * CHECK: total = subtotal - discount + tax, every component >= 0,
--     tax stays 0 (no GST configuration exists — none is invented), and
--     total_paise equals the verified payment amount (an invoice receipts
--     exactly what was paid).
--   * status is always 'paid' for rows this system creates: invoices are
--     only ever generated from verified success. The CHECK bounds future
--     refinement (e.g. credit notes) without weakening the invariant.
--   * customer_token: 256-bit CSPRNG public token (Base64URL, 43 chars)
--     so a customer can retrieve their receipt without an account —
--     same mechanism as quotation public tokens (Migration 012).
--     UNIQUE partial index; the token never contains internal ids.
--   * Extends notifications.type with INVOICE_GENERATED so the existing
--     V3-P3 notification architecture records the event (widening pattern
--     of Migrations 010/011 — no second notification system).
--
-- EXPLICITLY OUT OF SCOPE:
--   * No change to bookings / payments / quotations / quotation_items.
--   * No PDF generation, no refunds table, no tax/GST rates.
--
-- IDEMPOTENCE: every statement is re-runnable (IF NOT EXISTS / IF EXISTS)
-- and nothing is dropped or altered destructively.
--
-- Rollback: backend/src/db/migrations/rollback/013_create_invoices.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: deterministic invoice number source (server-side nextval, like
-- quotation_number_seq in Migration 011).
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS invoice_number_seq
    AS BIGINT
    START WITH 1
    INCREMENT BY 1
    NO CYCLE;

-- ---------------------------------------------------------------------------
-- Step 2: invoices table.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoices (
    id                BIGSERIAL PRIMARY KEY,

    -- Exactly one invoice per verified successful payment.
    payment_id        BIGINT      NOT NULL
                      REFERENCES payments (id) ON DELETE RESTRICT,

    -- Denormalized references (server-filled from the payment row) for
    -- print/admin queries. RESTRICT: never silently orphaned.
    booking_id        BIGINT      NOT NULL
                      REFERENCES bookings (id) ON DELETE RESTRICT,
    quotation_id      BIGINT
                      REFERENCES quotations (id) ON DELETE RESTRICT,

    invoice_number    TEXT        NOT NULL
                      CHECK (invoice_number ~ '^INV-[0-9]{6,}$')
                      UNIQUE,

    status            TEXT        NOT NULL DEFAULT 'paid'
                      CHECK (status IN ('paid')),

    -- Amounts: INTEGER paise only, server-copied from verified data.
    subtotal_paise    INT         NOT NULL
                      CHECK (subtotal_paise >= 0),
    discount_paise    INT         NOT NULL DEFAULT 0
                      CHECK (discount_paise >= 0),
    tax_paise         INT         NOT NULL DEFAULT 0
                      CHECK (tax_paise >= 0),
    total_paise       INT         NOT NULL
                      CHECK (total_paise >= 0),

    -- The invoiced amount must equal the verified payment amount.
    -- (An invoice receipts exactly what was actually paid.)
    amount_paise      INT         NOT NULL
                      CHECK (amount_paise > 0),

    currency          TEXT        NOT NULL DEFAULT 'INR'
                      CHECK (currency = 'INR'),

    payment_reference TEXT,
    payment_method    TEXT,

    -- Customer receipt access (same 43-char Base64URL scheme as Migration 012).
    customer_token    TEXT,

    issue_date        DATE        NOT NULL DEFAULT CURRENT_DATE,

    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- Cross-field financial invariant (same convention as Migration 011):
    -- total = subtotal - discount + tax with non-negative components,
    -- evaluated at statement time so no UPDATE can break it, and the
    -- total must equal the verified payment amount.
    CONSTRAINT invoices_financials_check CHECK (
        total_paise = subtotal_paise - discount_paise + tax_paise
        AND total_paise >= 0
        AND total_paise = amount_paise
    )
);

-- ---------------------------------------------------------------------------
-- Step 3: uniqueness + lookup indexes.
-- ---------------------------------------------------------------------------
-- Structural idempotency: repeated payment-success/webhook events can never
-- create a second invoice for the same payment.
CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_payment
    ON invoices (payment_id);

-- One booking may have several invoices over time (multiple payments), but
-- lookups are indexed. No uniqueness on booking_id.
CREATE INDEX IF NOT EXISTS idx_invoices_booking
    ON invoices (booking_id);

CREATE INDEX IF NOT EXISTS idx_invoices_quotation
    ON invoices (quotation_id)
    WHERE quotation_id IS NOT NULL;

-- Customer receipt token: constant-time unique lookup, no internal ids.
CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_customer_token
    ON invoices (customer_token)
    WHERE customer_token IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_customer_token
    ON invoices (customer_token)
    WHERE customer_token IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Step 4: widen notifications.type with INVOICE_GENERATED (same widening
-- pattern as Migrations 010/011 — the ONE notification architecture).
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
-- Step 5: assertions — schema shape, or roll back.
-- ---------------------------------------------------------------------------
DO $m13_assert$
BEGIN
    IF to_regclass('public.invoices') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: invoices table missing after Migration 013.';
    END IF;
    IF to_regclass('public.invoice_number_seq') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: invoice_number_seq missing after Migration 013.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.invoices'::regclass AND contype = 'f'
    ) THEN
        RAISE EXCEPTION 'ASSERT: invoices foreign keys missing after Migration 013.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'uq_invoices_payment'
    ) THEN
        RAISE EXCEPTION 'ASSERT: uq_invoices_payment missing after Migration 013.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.invoices'::regclass
          AND conname = 'invoices_financials_check'
    ) THEN
        RAISE EXCEPTION 'ASSERT: invoices_financials_check missing after Migration 013.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.notifications'::regclass
          AND conname = 'notifications_type_check'
          AND pg_get_constraintdef(oid) LIKE '%INVOICE_GENERATED%'
    ) THEN
        RAISE EXCEPTION 'ASSERT: notifications_type_check missing INVOICE_GENERATED after Migration 013.';
    END IF;
END
$m13_assert$;

COMMIT;
