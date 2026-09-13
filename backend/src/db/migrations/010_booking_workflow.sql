-- ============================================================================
-- Gargi Pest Controls — Migration 010: booking service workflow (V4-P1)
-- Internal booking/service lifecycle — statuses, scheduling, notes, assignment
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/010_booking_workflow.sql
--
-- Scope (V4-P1 — nothing more):
--   * Extends bookings.status CHECK to the full internal lifecycle:
--       pending → confirmed → assigned → in_progress → completed
--       (cancelled remains reachable from pending / confirmed / assigned)
--     Existing rows (pending/confirmed/completed/cancelled) are preserved.
--   * Adds nullable workflow columns to bookings:
--       confirmed_date      DATE         (admin-set service date)
--       confirmed_time      TEXT         (admin-set slot, same 5 slots as
--                                         preferred_time — 'morning' spelling
--                                         preserved for compatibility)
--       admin_notes         TEXT         (internal notes, never customer-facing)
--       assigned_to         TEXT         (free-form assignment info — NO worker
--                                         accounts are created in V4-P1)
--       service_started_at  TIMESTAMPTZ  (set when → in_progress)
--       service_completed_at TIMESTAMPTZ (set when → completed)
--   * Extends notifications.type CHECK with BOOKING_ASSIGNED and
--     BOOKING_IN_PROGRESS so the existing V3-P3 notification architecture
--     records the new lifecycle events (no second notification system).
--
-- EXPLICITLY OUT OF SCOPE:
--   * No worker/employee accounts, no employee-management system.
--   * No triggers/functions, no customer-facing schema change, no pricing,
--     no changes to payments / admins / customers / services.
--
-- IDEMPOTENCE: every statement is re-runnable (IF NOT EXISTS / DROP ... IF
-- EXISTS) and nothing is dropped or altered destructively — the same safe
-- convention as Migrations 007/008/009. Existing data is never modified.
--
-- Rollback: backend/src/db/migrations/rollback/010_booking_workflow.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: extend bookings.status to the full V4-P1 lifecycle. The original
-- inline CHECK (schema.sql) is auto-named bookings_status_check; drop it if
-- present and re-add a named constraint with the wider domain. No rows are
-- modified — all existing statuses remain valid values.
-- ---------------------------------------------------------------------------
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_status_check;

ALTER TABLE bookings
    ADD CONSTRAINT bookings_status_check
    CHECK (status IN (
        'pending', 'confirmed', 'assigned', 'in_progress',
        'completed', 'cancelled'
    ));

-- ---------------------------------------------------------------------------
-- Step 2: workflow columns (all nullable — existing bookings keep working).
-- confirmed_time uses the SAME slot values as preferred_time (the 'morning'
-- spelling is the historical compatibility value used across the codebase).
-- ---------------------------------------------------------------------------
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS confirmed_date DATE;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS confirmed_time TEXT;
-- (constraint added separately below so IF NOT EXISTS stays simple)

DO $m10_confirmed_time$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.bookings'::regclass
          AND conname = 'bookings_confirmed_time_check'
    ) THEN
        ALTER TABLE bookings
            ADD CONSTRAINT bookings_confirmed_time_check
            CHECK (confirmed_time IN (
                'morning', 'midday', 'afternoon', 'evening', 'flexible'
            ));
    END IF;
END
$m10_confirmed_time$;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS admin_notes TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS assigned_to TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS service_started_at TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS service_completed_at TIMESTAMPTZ;

-- Admin dashboard filters/sorts by status + recency (existing index). A
-- secondary index on status + confirmed_date supports "upcoming confirmed"
-- queries without touching the existing index.
CREATE INDEX IF NOT EXISTS idx_bookings_status_confirmed
    ON bookings (status, confirmed_date);

-- ---------------------------------------------------------------------------
-- Step 3: extend notifications.type with the two new lifecycle events so the
-- existing V3-P3 notification architecture records assigned / in_progress.
-- The original inline CHECK (Migration 008) is auto-named
-- notifications_type_check; replace it with the same name + wider domain.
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
        'PAYMENT_FAILED'
    ));

-- ---------------------------------------------------------------------------
-- Step 4: assertions — schema shape + existing data untouched, or roll back.
-- ---------------------------------------------------------------------------
DO $m10_assert$
DECLARE
    status_def  text;
    missing_col bigint;
    bad_status  bigint;
    notif_def   text;
BEGIN
    -- bookings.status CHECK covers the full lifecycle.
    SELECT pg_get_constraintdef(oid) INTO status_def
    FROM pg_constraint
    WHERE conrelid = 'public.bookings'::regclass
      AND conname = 'bookings_status_check';
    IF status_def IS NULL
       OR status_def NOT LIKE '%assigned%'
       OR status_def NOT LIKE '%in_progress%' THEN
        RAISE EXCEPTION 'ASSERT: bookings_status_check missing or incomplete after Migration 010.';
    END IF;

    -- All six workflow columns exist.
    SELECT count(*) INTO missing_col
    FROM pg_attribute
    WHERE attrelid = 'public.bookings'::regclass
      AND attname IN (
          'confirmed_date', 'confirmed_time', 'admin_notes', 'assigned_to',
          'service_started_at', 'service_completed_at'
      )
      AND NOT attisdropped;
    IF missing_col <> 6 THEN
        RAISE EXCEPTION 'ASSERT: expected 6 workflow columns, found %.', missing_col;
    END IF;

    -- Existing bookings are preserved: every row still has a valid status and
    -- the row count is untouched by this migration (no insert/delete/update).
    SELECT count(*) INTO bad_status
    FROM bookings
    WHERE status NOT IN (
        'pending', 'confirmed', 'assigned', 'in_progress',
        'completed', 'cancelled'
    );
    IF bad_status <> 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) with a status outside the lifecycle.', bad_status;
    END IF;

    -- notifications.type CHECK accepts the two new lifecycle events.
    SELECT pg_get_constraintdef(oid) INTO notif_def
    FROM pg_constraint
    WHERE conrelid = 'public.notifications'::regclass
      AND conname = 'notifications_type_check';
    IF notif_def IS NULL
       OR notif_def NOT LIKE '%BOOKING_ASSIGNED%'
       OR notif_def NOT LIKE '%BOOKING_IN_PROGRESS%' THEN
        RAISE EXCEPTION 'ASSERT: notifications_type_check missing or incomplete after Migration 010.';
    END IF;
END
$m10_assert$;

COMMIT;