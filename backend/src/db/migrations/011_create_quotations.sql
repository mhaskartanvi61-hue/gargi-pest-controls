-- ============================================================================
-- Gargi Pest Controls — Migration 011: quotation management (V4-P2)
-- quotations + quotation_items — financial records linked to bookings
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/011_create_quotations.sql
--
-- Scope (V4-P2 — nothing more):
--   * Creates ONLY the quotations + quotation_items tables, their
--     constraints/indexes, and one BIGINT sequence for deterministic
--     server-side quotation numbering (GPC-Q-000001 format; uniqueness is
--     enforced by UNIQUE, not by timestamps).
--   * quotations.booking_id → bookings(id) ON DELETE RESTRICT: a quotation
--     is a financial/business record and must never be silently orphaned.
--     Bookings referenced by quotations cannot be deleted while the
--     quotation exists (same policy as payments, Migration 009).
--   * All amounts are INTEGER paise (never floating point), mirroring the
--     payments table convention (Migration 009).
--   * status CHECK bounds the controlled lifecycle:
--       draft → sent → accepted | rejected | expired | cancelled
--       draft → cancelled
--     Transition ENFORCEMENT is application-side (quotation.service.js);
--     the CHECK only bounds the values the database will ever hold.
--   * tax_paise is NOT NULL DEFAULT 0: no GST/tax configuration exists yet.
--     The application keeps tax pinned to zero and MUST NOT invent a rate.
--     Real tax settings are a later business input.
--   * Extends notifications.type CHECK with the quotation events QUOTE_SENT,
--     QUOTE_ACCEPTED, QUOTE_REJECTED, QUOTE_EXPIRED so the existing V3-P3
--     notification architecture records them (no second notification system).
--
-- EXPLICITLY OUT OF SCOPE:
--   * No change to bookings / payments / notifications / customers /
--     services / admins. No triggers, no functions, no price catalog,
--     no customer-facing quotation endpoints.
--
-- IDEMPOTENCE: every statement is re-runnable (IF NOT EXISTS / IF EXISTS)
-- and nothing is dropped or altered destructively — the same safe
-- convention as Migrations 007–010. Existing data is never modified.
--
-- Rollback: backend/src/db/migrations/rollback/011_create_quotations.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: deterministic quotation number source. The application takes the
-- next value with nextval() inside the creation transaction; the UNIQUE
-- constraint is the real guarantee. (nextval is transactional-safe here:
-- a rolled-back insert consumes one number, which is harmless — numbers stay
-- gap-free-enough and always unique/monotonic.)
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS quotation_number_seq
    AS BIGINT
    START WITH 1
    INCREMENT BY 1
    NO CYCLE;

-- ---------------------------------------------------------------------------
-- Step 2: quotations — one row per quotation document.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS quotations (
    id                BIGSERIAL PRIMARY KEY,
    quotation_number  TEXT        NOT NULL
                      CHECK (quotation_number ~ '^GPC-Q-[0-9]{6,}$'),
    booking_id        BIGINT      NOT NULL
                      REFERENCES bookings (id) ON DELETE RESTRICT,
    status            TEXT        NOT NULL DEFAULT 'draft'
                      CHECK (status IN (
                          'draft', 'sent', 'accepted',
                          'rejected', 'expired', 'cancelled'
                      )),
    issue_date        DATE,
    valid_until       DATE,
    subtotal_paise    INT         NOT NULL
                      CHECK (subtotal_paise >= 0),
    discount_paise    INT         NOT NULL DEFAULT 0
                      CHECK (discount_paise >= 0),
    tax_paise         INT         NOT NULL DEFAULT 0
                      CHECK (tax_paise >= 0),
    total_paise       INT         NOT NULL
                      CHECK (total_paise >= 0),
    currency          TEXT        NOT NULL DEFAULT 'INR'
                      CHECK (currency = 'INR'),
    customer_notes    TEXT,
    terms_conditions  TEXT,
    internal_notes    TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Quotation numbers are unique — the database is the final authority.
-- (Partial not needed: every quotation must have a unique number.)
CREATE UNIQUE INDEX IF NOT EXISTS uq_quotations_number
    ON quotations (quotation_number);

-- Each booking can have quotations; admin views filter by booking.
CREATE INDEX IF NOT EXISTS idx_quotations_booking
    ON quotations (booking_id);

-- Admin dashboard filters/lists by status + recency.
CREATE INDEX IF NOT EXISTS idx_quotations_status_created
    ON quotations (status, created_at DESC);

-- ---------------------------------------------------------------------------
-- Step 3: integrity — stored totals must agree with each other.
-- total = subtotal - discount + tax (all >= 0). This CHECK makes a stale or
-- tampered total impossible at the storage layer, on top of the
-- application-side recalculation (the server is the calculation authority).
-- ---------------------------------------------------------------------------
DO $m11_total_check$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.quotations'::regclass
          AND conname = 'quotations_total_check'
    ) THEN
        ALTER TABLE quotations
            ADD CONSTRAINT quotations_total_check
            CHECK (total_paise = subtotal_paise - discount_paise + tax_paise
                   AND total_paise >= 0);
    END IF;
END
$m11_total_check$;

-- Issue date / validity relationship: when both are set, validity must not
-- end before the issue date.
DO $m11_dates_check$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.quotations'::regclass
          AND conname = 'quotations_dates_check'
    ) THEN
        ALTER TABLE quotations
            ADD CONSTRAINT quotations_dates_check
            CHECK (valid_until IS NULL OR issue_date IS NULL
                   OR valid_until >= issue_date);
    END IF;
END
$m11_dates_check$;

-- ---------------------------------------------------------------------------
-- Step 4: quotation_items — line items belong to exactly one quotation and
-- are removed with it (ON DELETE CASCADE): items have no meaning without
-- their parent document.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS quotation_items (
    id               BIGSERIAL PRIMARY KEY,
    quotation_id     BIGINT      NOT NULL
                     REFERENCES quotations (id) ON DELETE CASCADE,
    description      TEXT        NOT NULL
                     CHECK (length(btrim(description)) > 0),
    quantity         INT         NOT NULL
                     CHECK (quantity > 0),
    unit_price_paise INT         NOT NULL
                     CHECK (unit_price_paise >= 0),
    line_total_paise INT         NOT NULL
                     CHECK (line_total_paise = quantity * unit_price_paise),
    sort_order       INT         NOT NULL DEFAULT 0,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quotation_items_quotation
    ON quotation_items (quotation_id, sort_order);

-- ---------------------------------------------------------------------------
-- Step 5: extend notifications.type with the quotation events so the existing
-- V3-P3 notification architecture records QUOTE_SENT / QUOTE_ACCEPTED /
-- QUOTE_REJECTED / QUOTE_EXPIRED (same widening pattern as Migration 010).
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
-- Step 6: assertions — schema shape, or roll back.
-- ---------------------------------------------------------------------------
DO $m11_assert$
BEGIN
    IF to_regclass('public.quotations') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: quotations table missing after Migration 011.';
    END IF;
    IF to_regclass('public.quotation_items') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: quotation_items table missing after Migration 011.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.quotations'::regclass AND contype = 'f'
    ) THEN
        RAISE EXCEPTION 'ASSERT: quotations.booking_id foreign key missing.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'uq_quotations_number'
    ) THEN
        RAISE EXCEPTION 'ASSERT: unique quotation number index missing.';
    END IF;
    IF to_regclass('public.quotation_number_seq') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: quotation_number_seq missing after Migration 011.';
    END IF;

    -- notifications.type CHECK accepts the quotation events.
    DECLARE
        notif_def text;
    BEGIN
        SELECT pg_get_constraintdef(oid) INTO notif_def
        FROM pg_constraint
        WHERE conrelid = 'public.notifications'::regclass
          AND conname = 'notifications_type_check';
        IF notif_def IS NULL OR notif_def NOT LIKE '%QUOTE_SENT%' THEN
            RAISE EXCEPTION 'ASSERT: notifications_type_check missing or incomplete after Migration 011.';
        END IF;
    END;
END
$m11_assert$;

COMMIT;
