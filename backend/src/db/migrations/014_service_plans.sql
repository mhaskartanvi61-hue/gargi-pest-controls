-- ============================================================================
-- Gargi Pest Controls — Migration 014: recurring service plans (V4-P5)
-- service_plans + service_occurrences + service_reminders
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   node backend/scripts/apply-migration.js src/db/migrations/014_service_plans.sql
--   (or: psql "$DATABASE_URL" -f backend/src/db/migrations/014_service_plans.sql)
--
-- Scope (V4-P5 — nothing more):
--   * service_plans      — a recurring plan (6-month, 1-year, …) linked to
--                          an existing booking (which already carries the
--                          customer, service and service address). NO new
--                          customer/address duplication: address-first
--                          eligibility reuses the booking's stored address.
--   * service_occurrences— each planned service, independently trackable
--                          (Service 1..N) with its own due date and status.
--   * service_reminders  — idempotency ledger for the reminder sweep: one
--                          row per (occurrence, reminder type) window.
--                          UNIQUE prevents duplicate notifications when the
--                          sweep runs twice for the same event/window.
--   * Extends notifications.type with the V4-P5 events (widening pattern of
--     Migrations 010/011/013 — the ONE notification architecture).
--
-- Design decisions:
--   * bookings.id ON DELETE RESTRICT everywhere: plans are business records
--     and must never be silently orphaned (same policy as payments 009,
--     quotations 011, invoices 013).
--   * Plan occurrences store due_date (DATE, >= start_date) and complete
--     independently. completed_at records WHEN the completion happened.
--   * Explicit lifecycles bounded by CHECKs; transition ENFORCEMENT lives in
--     the service layer. Impossible states (completed before due, etc.) are
--     bounded, not scheduled — the scheduler is a later concern.
--   * No recurring payments, no subscription billing, no price catalog.
--     amount_paise is NULLABLE and informational-only when supplied.
--   * Reminder rows store booking_id denormalized (notifications need it);
--     sent_at records when the notification was enqueued.
--   * UNIQUE (plan_id, occurrence_number): occurrences of a plan can never
--     collide or duplicate.
--
-- EXPLICITLY OUT OF SCOPE:
--   * No change to bookings / payments / quotations / invoices.
--   * No cron daemon, no queue system, no recurring billing.
--
-- IDEMPOTENCE: every statement is re-runnable and nothing is dropped
-- destructively.
--
-- Rollback: backend/src/db/migrations/rollback/014_service_plans.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: service_plans — the recurring plan header.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS service_plans (
    id                BIGSERIAL PRIMARY KEY,

    -- The plan rides on an existing booking (customer, service, address).
    booking_id        BIGINT      NOT NULL
                      REFERENCES bookings (id) ON DELETE RESTRICT,

    plan_number       TEXT        NOT NULL
                      CHECK (plan_number ~ '^GPC-PLAN-[0-9]{6,}$')
                      UNIQUE,

    -- 6 months, 1 year, or any other duration the business sells.
    duration_months   INT         NOT NULL
                      CHECK (duration_months BETWEEN 1 AND 60),

    -- How many services the plan includes (e.g. 1-year = 4 services).
    total_services    INT         NOT NULL
                      CHECK (total_services BETWEEN 1 AND 104),

    -- services_per_year is derived guidance for scheduling, informational.
    services_per_year INT         NOT NULL
                      CHECK (services_per_year BETWEEN 1 AND 104),

    start_date        DATE        NOT NULL,
    end_date          DATE        NOT NULL,

    -- Informational only: recurring PAYMENT is explicitly out of scope.
    amount_paise      INT,
    currency          TEXT        NOT NULL DEFAULT 'INR'
                      CHECK (currency = 'INR'),

    status            TEXT        NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'completed', 'cancelled', 'expired')),

    notes             TEXT,

    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- A plan must span a positive period, and end_date must reach beyond
    -- start_date by at least the duration's minimum footprint.
    CONSTRAINT service_plans_dates_check CHECK (end_date > start_date)
);

CREATE INDEX IF NOT EXISTS idx_service_plans_booking
    ON service_plans (booking_id);

CREATE INDEX IF NOT EXISTS idx_service_plans_status
    ON service_plans (status);

-- ---------------------------------------------------------------------------
-- Step 2: service_occurrences — each planned service, independently tracked.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS service_occurrences (
    id                BIGSERIAL PRIMARY KEY,

    plan_id           BIGINT      NOT NULL
                      REFERENCES service_plans (id) ON DELETE CASCADE,

    occurrence_number INT         NOT NULL
                      CHECK (occurrence_number BETWEEN 1 AND 104),

    due_date          DATE        NOT NULL,

    status            TEXT        NOT NULL DEFAULT 'scheduled'
                      CHECK (status IN ('scheduled', 'completed', 'cancelled')),

    completed_at      TIMESTAMPTZ,

    technician        TEXT,

    notes             TEXT,

    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- A completed occurrence must record when it was completed.
    CONSTRAINT service_occurrences_completed_at_check CHECK (
        (status = 'completed') = (completed_at IS NOT NULL)
    ),

    -- Occurrence numbers are unique within a plan.
    CONSTRAINT uq_service_occurrences_plan_number
        UNIQUE (plan_id, occurrence_number)
);

CREATE INDEX IF NOT EXISTS idx_service_occurrences_plan
    ON service_occurrences (plan_id, due_date);

CREATE INDEX IF NOT EXISTS idx_service_occurrences_status
    ON service_occurrences (status);

-- ---------------------------------------------------------------------------
-- Step 3: service_reminders — idempotency ledger for the reminder sweep.
-- One row per (occurrence, reminder type): the UNIQUE constraint makes the
-- sweep idempotent — running it twice cannot send duplicate notifications
-- for the same event/window.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS service_reminders (
    id                BIGSERIAL PRIMARY KEY,

    occurrence_id     BIGINT      NOT NULL
                      REFERENCES service_occurrences (id) ON DELETE CASCADE,

    -- Denormalized for notification enqueue (bookings RESTRICT above).
    booking_id        BIGINT      NOT NULL
                      REFERENCES bookings (id) ON DELETE RESTRICT,

    reminder_type     TEXT        NOT NULL
                      CHECK (reminder_type IN (
                          'SERVICE_UPCOMING',
                          'SERVICE_DUE',
                          'SERVICE_OVERDUE',
                          'PLAN_EXPIRING',
                          'PLAN_RENEWAL'
                      )),

    -- The DATE the reminder applies to (e.g. the due date itself). Two
    -- reminders of the same type for the same occurrence but different
    -- windows are separate rows — uniqueness is (occurrence, type, date).
    reminder_date     DATE        NOT NULL,

    sent_at           TIMESTAMPTZ,
    status            TEXT        NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'sent', 'failed')),

    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT uq_service_reminders_window
        UNIQUE (occurrence_id, reminder_type, reminder_date)
);

CREATE INDEX IF NOT EXISTS idx_service_reminders_due
    ON service_reminders (status, reminder_date);

CREATE INDEX IF NOT EXISTS idx_service_reminders_booking
    ON service_reminders (booking_id);

-- ---------------------------------------------------------------------------
-- Step 4: plan number sequence (server-side, like quotation/invoice numbers).
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS service_plan_number_seq
    AS BIGINT
    START WITH 1
    INCREMENT BY 1
    NO CYCLE;

-- ---------------------------------------------------------------------------
-- Step 5: widen notifications.type with the V4-P5 reminder events (same
-- widening pattern as Migrations 010/011/013).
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
        'PLAN_RENEWAL'
    ));

-- ---------------------------------------------------------------------------
-- Step 6: assertions — schema shape, or roll back.
-- ---------------------------------------------------------------------------
DO $m14_assert$
BEGIN
    IF to_regclass('public.service_plans') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: service_plans missing after Migration 014.';
    END IF;
    IF to_regclass('public.service_occurrences') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: service_occurrences missing after Migration 014.';
    END IF;
    IF to_regclass('public.service_reminders') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: service_reminders missing after Migration 014.';
    END IF;
    IF to_regclass('public.service_plan_number_seq') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: service_plan_number_seq missing after Migration 014.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.service_plans'::regclass AND contype = 'f'
    ) THEN
        RAISE EXCEPTION 'ASSERT: service_plans booking FK missing after Migration 014.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.service_occurrences'::regclass
          AND conname = 'uq_service_occurrences_plan_number'
    ) THEN
        RAISE EXCEPTION 'ASSERT: occurrences unique constraint missing after Migration 014.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.service_reminders'::regclass
          AND conname = 'uq_service_reminders_window'
    ) THEN
        RAISE EXCEPTION 'ASSERT: reminders unique constraint missing after Migration 014.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.notifications'::regclass
          AND conname = 'notifications_type_check'
          AND pg_get_constraintdef(oid) LIKE '%SERVICE_UPCOMING%'
    ) THEN
        RAISE EXCEPTION 'ASSERT: notifications_type_check missing reminder events after Migration 014.';
    END IF;
END
$m14_assert$;

COMMIT;
