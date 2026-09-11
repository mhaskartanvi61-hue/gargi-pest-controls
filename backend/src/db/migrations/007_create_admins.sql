-- ============================================================================
-- Gargi Pest Controls — Migration 007: create admins table
-- V3-P1 Admin Authentication — minimal structure, nothing more
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/007_create_admins.sql
--
-- Scope (approved plan — nothing more):
--   * Creates ONLY the admins table (id, username UNIQUE, password_hash,
--     active, created_at, updated_at) + 1 secondary index.
--   * password_hash format is enforced by CHECK: scrypt$<salt hex>$<key hex>
--     (produced by backend/src/services/auth.service.js hashPassword).
--     Plaintext passwords are structurally impossible to insert.
--
-- EXPLICITLY OUT OF SCOPE:
--   * Any change to bookings / customers / customer_addresses / services.
--   * Roles, permissions, sessions table, refresh tokens, audit log.
--
-- IDEMPOTENCE: unlike Migrations 005/006 (which must run exactly once), this
-- migration is deliberately re-runnable — every statement uses IF NOT EXISTS
-- and nothing is dropped or altered. Re-running is always safe.
--
-- Admin accounts are provisioned separately (never committed):
--   node backend/scripts/create-admin.js <username>
--   (password supplied via ADMIN_PASSWORD environment variable)
--
-- Rollback: backend/src/db/migrations/rollback/007_create_admins.sql
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS admins (
    id              BIGSERIAL PRIMARY KEY,
    username        TEXT        NOT NULL,
    password_hash   TEXT        NOT NULL
                    CHECK (password_hash ~ '^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$'),
    active          BOOLEAN     NOT NULL DEFAULT true,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_admins_username UNIQUE (username)
);

-- Login lookups filter on active accounts.
CREATE INDEX IF NOT EXISTS idx_admins_active
    ON admins (active);

DO $m7_assert$
BEGIN
    IF to_regclass('public.admins') IS NULL THEN
        RAISE EXCEPTION 'ASSERT: admins table missing after Migration 007.';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.admins'::regclass AND conname = 'uq_admins_username'
    ) THEN
        RAISE EXCEPTION 'ASSERT: uq_admins_username constraint missing.';
    END IF;
END
$m7_assert$;

COMMIT;
