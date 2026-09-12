-- ============================================================================
-- Gargi Pest Controls — Migration 009: create payments table
-- V3-P3 Payment Data Model — TEST/SANDBOX only (no live money processing)
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/009_create_payments.sql
--
-- Scope (nothing more):
--   * Creates ONLY the payments table + 3 secondary indexes.
--   * booking_id → bookings(id) ON DELETE RESTRICT: a payment record can
--     never be silently orphaned (money records are independent of test
--     cleanup that may remove bookings).
--   * provider_order_id / provider_payment_id are unique where present
--     (partial unique indexes) — duplicate webhook/callback events can never
--     create duplicate payment rows.
--   * amount is stored server-side in paise (INTEGER, positive); currency is
--     fixed to INR by CHECK. The client can never choose either.
--   * status CHECK covers the full lifecycle:
--     pending → authorized → paid | failed | cancelled | refunded
--
-- EXPLICITLY OUT OF SCOPE:
--   * Any change to bookings / customers / customer_addresses / services /
--     admins / notifications. No triggers, no functions, no refunds table.
--
-- IDEMPOTENCE: every statement uses IF NOT EXISTS and nothing is dropped or
-- altered. Re-running is always safe (same convention as Migrations 007/008).
--
-- Rollback: backend/src/db/migrations/rollback/009_create_payments.sql
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS payments (
    id                  BIGSERIAL PRIMARY KEY,
    booking_id          BIGINT      NOT NULL
                        REFERENCES bookings (id) ON DELETE RESTRICT,
    provider            TEXT        NOT NULL
                        CHECK (provider IN ('razorpay')),
    provider_order_id   TEXT,
    provider_payment_id TEXT,
    amount_paise        INT         NOT NULL
                        CHECK (amount_paise > 0),
    currency            TEXT        NOT NULL DEFAULT 'INR'
                        CHECK (currency = 'INR'),
    status              TEXT        NOT NULL DEFAULT 'pending'
                        CHECK (status IN (
                            'pending', 'authorized', 'paid',
                            'failed', 'cancelled', 'refunded'
                        )),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at             TIMESTAMPTZ
);

-- One active order per booking is the norm; uniqueness prevents duplicate
-- orders for the same booking (enforced application-side too).
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_booking_pending
    ON payments (booking_id) WHERE status IN ('pending', 'authorized');

-- Provider identifiers are globally unique where present.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_provider_order
    ON payments (provider_order_id) WHERE provider_order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_provider_payment
    ON payments (provider_payment_id) WHERE provider_payment_id IS NOT NULL;

-- Admin lookups by booking.
CREATE INDEX IF NOT EXISTS idx_payments_booking
    ON payments (booking_id);

DO $m9_assert$
BEGIN
    IF to_regclass('public.payments') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: payments table missing after Migration 009.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.payments'::regclass AND contype = 'f'
    ) THEN
        RAISE EXCEPTION 'ASSERT: payments.booking_id foreign key missing.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'uq_payments_provider_payment'
    ) THEN
        RAISE EXCEPTION 'ASSERT: partial unique index uq_payments_provider_payment missing.';
    END IF;
END
$m9_assert$;

COMMIT;