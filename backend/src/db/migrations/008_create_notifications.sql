-- ============================================================================
-- Gargi Pest Controls — Migration 008: create notifications table
-- V3-P3 Notification Architecture — audit trail for booking/payment events
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/008_create_notifications.sql
--
-- Scope (nothing more):
--   * Creates ONLY the notifications table + 1 secondary index.
--   * Every row records: booking, event type, channel, recipient, and the
--     provider outcome (pending → sent | failed). A row is created BEFORE a
--     provider is attempted and updated only when the provider confirms.
--   * Notifications NEVER control booking state — they are an audit trail.
--
-- EXPLICITLY OUT OF SCOPE:
--   * Any change to bookings / customers / customer_addresses / services /
--     admins. No triggers, no functions, no email/WhatsApp sending.
--
-- IDEMPOTENCE: every statement uses IF NOT EXISTS and nothing is dropped or
-- altered. Re-running is always safe (same convention as Migration 007).
--
-- Rollback: backend/src/db/migrations/rollback/008_create_notifications.sql
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS notifications (
    id               BIGSERIAL PRIMARY KEY,
    -- Notifications belong to the booking lifecycle: removing a booking
    -- (test cleanup only; real bookings are never deleted) removes its
    -- notification trail. Payments use RESTRICT (008/009 keep them
    -- independent so money records can never be silently dropped).
    booking_id       BIGINT      NOT NULL
                     REFERENCES bookings (id) ON DELETE CASCADE,
    type             TEXT        NOT NULL
                     CHECK (type IN (
                         'BOOKING_CREATED',
                         'BOOKING_CONFIRMED',
                         'BOOKING_COMPLETED',
                         'BOOKING_CANCELLED',
                         'PAYMENT_SUCCESS',
                         'PAYMENT_FAILED'
                     )),
    channel          TEXT        NOT NULL DEFAULT 'log'
                     CHECK (channel IN ('email', 'log')),
    recipient        TEXT        NOT NULL DEFAULT '',
    status           TEXT        NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'sent', 'failed')),
    provider         TEXT,
    provider_message TEXT,
    attempts         INT         NOT NULL DEFAULT 0,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Admin/audit lookups group by booking, newest first.
CREATE INDEX IF NOT EXISTS idx_notifications_booking_created
    ON notifications (booking_id, created_at DESC);

DO $m8_assert$
BEGIN
    IF to_regclass('public.notifications') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: notifications table missing after Migration 008.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.notifications'::regclass AND contype = 'f'
    ) THEN
        RAISE EXCEPTION 'ASSERT: notifications.booking_id foreign key missing.';
    END IF;
END
$m8_assert$;

COMMIT;