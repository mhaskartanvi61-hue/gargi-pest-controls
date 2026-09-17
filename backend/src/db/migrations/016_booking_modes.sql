-- ============================================================================
-- Gargi Pest Controls — Migration 016: booking modes (residential /
-- commercial-institutional) — V4-PB
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   node backend/scripts/apply-migration.js src/db/migrations/016_booking_modes.sql
--   (or: psql "$DATABASE_URL" -f backend/src/db/migrations/016_booking_modes.sql)
--
-- BUSINESS RULE (Phase B):
--   A booking is either a HOME/BUNGALOW (residential) enquiry or a
--   BUILDING/SOCIETY/SCHOOL/COMPANY (commercial/institutional) enquiry.
--   Commercial bookings additionally carry WHO the organization is and WHO
--   the contact person is, so quotations can address the right party.
--
-- Scope (V4-PB — nothing more):
--   * bookings.booking_mode — NOT NULL DEFAULT 'residential'. The two-value
--     domain is enforced by a named CHECK (bookings_booking_mode_check):
--       'residential' → Home / Bungalow
--       'commercial'  → Building / Society / School / Company
--     The DEFAULT means every pre-existing row and every insert that does
--     not send a mode (older API clients, existing integrations) continues
--     to work unchanged as a residential booking — no data backfill needed
--     and none is performed.
--   * bookings.org_name         — nullable TEXT. Organization / building /
--                                  society / school / company name.
--   * bookings.org_contact_name — nullable TEXT. Contact person at the
--                                  organization (distinct from the enquiry
--                                  submitter stored in bookings.name).
--   * bookings.org_type         — nullable TEXT, constrained to a small
--                                  closed domain when present:
--                                  'building' | 'society' | 'school' |
--                                  'company' | 'other'
--   * Index for admin filtering by mode (idx_bookings_booking_mode).
--
-- DESIGN NOTES:
--   * No existing column, constraint or table is modified or dropped. The
--     schema.sql baseline (V3.1) is NOT touched — new columns live only in
--     this migration, following the same convention as Migrations 010/015.
--   * Commercial-only columns are plain NULLABLE columns: 'residential'
--     rows leave them NULL, and a NOT NULL variant would break the
--     backward-compatible default path.
--   * The application layer (booking.schema.js) enforces the conditional
--     rule that commercial bookings provide org_name and org_type — the
--     database stays permissive so historical rows and future tooling are
--     never rejected by storage alone.
--
-- EXPLICITLY OUT OF SCOPE:
--   * No change to quotations / invoices / payments / notifications.
--   * No customer accounts, no multi-site mapping, no pricing.
--
-- IDEMPOTENCE: every statement is re-runnable (IF NOT EXISTS / guarded
-- constraint creation) and nothing is dropped or altered destructively.
-- Existing data is never modified.
--
-- Rollback: backend/src/db/migrations/rollback/016_booking_modes.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: bookings.booking_mode — the residential / commercial discriminator.
-- NOT NULL with a DEFAULT: existing rows get 'residential' automatically and
-- mode-less inserts keep working (backward compatibility by construction).
-- ---------------------------------------------------------------------------
ALTER TABLE bookings
    ADD COLUMN IF NOT EXISTS booking_mode TEXT
    NOT NULL DEFAULT 'residential';

DO $m16_mode_check$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.bookings'::regclass
          AND conname = 'bookings_booking_mode_check'
    ) THEN
        ALTER TABLE bookings
            ADD CONSTRAINT bookings_booking_mode_check
            CHECK (booking_mode IN ('residential', 'commercial'));
    END IF;
END
$m16_mode_check$;

-- ---------------------------------------------------------------------------
-- Step 2: commercial/institutional fields (all nullable — residential rows
-- and older clients leave them NULL; no backfill).
-- ---------------------------------------------------------------------------
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS org_name TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS org_contact_name TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS org_type TEXT;

DO $m16_org_type_check$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.bookings'::regclass
          AND conname = 'bookings_org_type_check'
    ) THEN
        ALTER TABLE bookings
            ADD CONSTRAINT bookings_org_type_check
            CHECK (org_type IS NULL OR org_type IN (
                'building', 'society', 'school', 'company', 'other'
            ));
    END IF;
END
$m16_org_type_check$;

-- Admin dashboards filter by mode (e.g. "show commercial enquiries").
CREATE INDEX IF NOT EXISTS idx_bookings_booking_mode
    ON bookings (booking_mode);

-- ---------------------------------------------------------------------------
-- Step 3: assertions — schema shape, or roll back.
-- ---------------------------------------------------------------------------
DO $m16_assert$
DECLARE
    missing_col bigint;
    mode_def    text;
    legacy_rows bigint;
    bad_domain  bigint;
BEGIN
    -- All four columns exist.
    SELECT count(*) INTO missing_col
    FROM pg_attribute
    WHERE attrelid = 'public.bookings'::regclass
      AND attname IN ('booking_mode', 'org_name', 'org_contact_name', 'org_type')
      AND NOT attisdropped;
    IF missing_col <> 4 THEN
        RAISE EXCEPTION 'ASSERT: expected 4 new columns, found %.', missing_col;
    END IF;

    -- booking_mode is NOT NULL with the residential default.
    SELECT pg_get_expr(adbin, adrelid) INTO mode_def
    FROM pg_attrdef
    WHERE adrelid = 'public.bookings'::regclass
      AND adnum = (SELECT attnum FROM pg_attribute
                   WHERE attrelid = 'public.bookings'::regclass
                     AND attname = 'booking_mode'
                     AND NOT attisdropped);
    IF mode_def IS NULL OR mode_def NOT LIKE '%residential%' THEN
        RAISE EXCEPTION 'ASSERT: bookings.booking_mode default is missing or wrong (%).', mode_def;
    END IF;

    -- Every existing row now carries a valid mode (the DEFAULT applies to
    -- all pre-existing rows without rewriting anything else).
    SELECT count(*) INTO legacy_rows FROM bookings WHERE booking_mode IS NULL;
    IF legacy_rows <> 0 THEN
        RAISE EXCEPTION 'ASSERT: % rows have NULL booking_mode after Migration 016.', legacy_rows;
    END IF;

    -- No row may carry a mode outside the two-value domain.
    SELECT count(*) INTO bad_domain
    FROM bookings WHERE booking_mode NOT IN ('residential', 'commercial');
    IF bad_domain <> 0 THEN
        RAISE EXCEPTION 'ASSERT: % rows have an out-of-domain booking_mode.', bad_domain;
    END IF;
END
$m16_assert$;

COMMIT;
