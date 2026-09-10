-- ============================================================================
-- Gargi Pest Controls — Migration 001: create customers table
-- V2 Customer/Address Foundation — Migration 1 of the approved plan
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/001_create_customers.sql
--
-- Scope (approved plan — nothing more):
--   * Adds ONLY the new customers table + 2 non-unique lookup indexes.
--   * No changes to bookings (no FK columns yet), no data backfill,
--     no auto-linking, no triggers, no hard UNIQUE constraints.
--
-- Rollback: backend/src/db/migrations/rollback/001_create_customers.sql
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS customers (
    id              BIGSERIAL PRIMARY KEY,
    customer_type   TEXT        NOT NULL DEFAULT 'residential'
                    CHECK (customer_type IN ('residential', 'commercial')),
    full_name       TEXT        NOT NULL,
    phone           TEXT        NOT NULL,
    email           TEXT        NOT NULL,
    notes           TEXT        NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Non-unique lookup indexes (deliberately NOT unique: dedupe rules are not
-- finalized and day-one data already contains repeated phone numbers).
CREATE INDEX IF NOT EXISTS idx_customers_phone
    ON customers (phone);

CREATE INDEX IF NOT EXISTS idx_customers_email
    ON customers (LOWER(email));

COMMIT;
