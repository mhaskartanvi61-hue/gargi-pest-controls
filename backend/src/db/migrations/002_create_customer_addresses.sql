-- ============================================================================
-- Gargi Pest Controls — Migration 002: create customer_addresses table
-- V2 Customer/Address Foundation — Migration 2 of the approved plan
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/002_create_customer_addresses.sql
--
-- Scope (approved plan — nothing more):
--   * Adds ONLY the new customer_addresses table + 2 indexes + 1 table-level
--     UNIQUE constraint (uq_customer_address).
--   * Depends on the customers table created by Migration 001
--     (customer_addresses.customer_id -> customers.id, ON DELETE CASCADE).
--   * No changes to bookings (no customer_id/address_id yet), no data backfill,
--     no auto-linking, no triggers, no lat/lng, no deactivation flag,
--     no additional UNIQUE constraints, no changes to customers.
--
-- Rollback: backend/src/db/migrations/rollback/002_create_customer_addresses.sql
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS customer_addresses (
    id              BIGSERIAL PRIMARY KEY,
    customer_id     BIGINT      NOT NULL
                    REFERENCES customers (id)
                    ON DELETE CASCADE,
    label           TEXT        NULL,
    address_line1   TEXT        NOT NULL,
    locality        TEXT        NOT NULL,
    city            TEXT        NOT NULL,
    pincode         CHAR(6)     NOT NULL
                    CHECK (pincode ~ '^[0-9]{6}$'),
    is_default      BOOLEAN     NOT NULL DEFAULT false,
    property_type   TEXT        NULL
                    CHECK (
                        property_type IS NULL
                        OR property_type IN (
                            'apartment',
                            'independent_house',
                            'office',
                            'retail',
                            'warehouse',
                            'industrial',
                            'other'
                        )
                    ),
    access_notes    TEXT        NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT uq_customer_address UNIQUE (customer_id, address_line1, pincode)
);

CREATE INDEX IF NOT EXISTS idx_custaddr_customer
    ON customer_addresses (customer_id);

CREATE INDEX IF NOT EXISTS idx_custaddr_city_pin
    ON customer_addresses (city, pincode);

COMMIT;
