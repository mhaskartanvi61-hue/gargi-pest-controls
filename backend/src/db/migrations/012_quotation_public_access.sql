-- ============================================================================
-- Gargi Pest Controls — Migration 012: customer quotation access (V4-P3)
-- Adds a secure, non-guessable public access token to the quotations table.
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/012_quotation_public_access.sql
--
-- Scope (V4-P3 — nothing more):
--   * quotations.public_token  — 43-char URL-safe Base64 (256 bits of CSPRNG
--     entropy, generated server-side with node:crypto randomBytes). The token
--     is the ONLY customer-facing authorization mechanism for viewing and
--     accepting/rejecting a quotation. Sequential quotation ids are never
--     exposed (prevents IDOR + token/quotation enumeration).
--   * quotations.public_token_sent_at — audit timestamp of when the current
--     token was issued to the customer (set when a quotation is sent).
--   * UNIQUE index on public_token: token lookups are constant, and no two
--     quotations can ever share a token.
--
-- DESIGN NOTES:
--   * The token is stored RAW (not hashed) so the admin can re-share the
--     same link; the value never appears in any customer response body.
--     Guessing a 256-bit token is computationally infeasible; the UNIQUE
--     index plus rate limiting keeps enumeration attempts ineffective.
--   * No change to any existing column, constraint, or table. Existing
--     V4-P2 behavior (admin workflow, financial CHECKs, numbering) is
--     untouched. Rows created before this migration get NULL tokens; a
--     token is generated the first time the quotation is sent.
--   * QUOTE_ACCEPTED / QUOTE_REJECTED customer events already exist in the
--     notifications.type CHECK (Migration 011) and are reused as-is —
--     no new notification types are introduced.
--
-- EXPLICITLY OUT OF SCOPE:
--   * No new tables. No changes to bookings / payments / customers /
--     services / admins / notifications. No customer accounts, no email
--     delivery changes.
--
-- IDEMPOTENCE: every statement is re-runnable (IF NOT EXISTS / IF EXISTS)
-- and nothing is dropped or altered destructively. Existing data is never
-- modified.
--
-- Rollback: backend/src/db/migrations/rollback/012_quotation_public_access.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Step 1: token columns (nullable — tokens are minted when a quotation is
-- sent, exactly like V4-P2's draft → sent flow).
-- ---------------------------------------------------------------------------
ALTER TABLE quotations
    ADD COLUMN IF NOT EXISTS public_token TEXT;

ALTER TABLE quotations
    ADD COLUMN IF NOT EXISTS public_token_sent_at TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- Step 2: token uniqueness + fast constant-time lookups by token.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_quotations_public_token
    ON quotations (public_token)
    WHERE public_token IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_quotations_public_token
    ON quotations (public_token)
    WHERE public_token IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Step 3: assertions — schema shape, or roll back.
-- ---------------------------------------------------------------------------
DO $m12_assert$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'quotations'
          AND column_name = 'public_token'
    ) THEN
        RAISE EXCEPTION 'ASSERT: quotations.public_token missing after Migration 012.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'quotations'
          AND column_name = 'public_token_sent_at'
    ) THEN
        RAISE EXCEPTION 'ASSERT: quotations.public_token_sent_at missing after Migration 012.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'uq_quotations_public_token'
    ) THEN
        RAISE EXCEPTION 'ASSERT: unique public token index missing after Migration 012.';
    END IF;
END
$m12_assert$;

COMMIT;
