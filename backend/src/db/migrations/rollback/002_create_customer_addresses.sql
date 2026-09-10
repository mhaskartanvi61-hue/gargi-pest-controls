-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 002 (create customer_addresses)
-- V2 Customer/Address Foundation
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (only if Migration 002 must be reversed):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/002_create_customer_addresses.sql
--
-- Removes ONLY the objects created by Migration 002:
--   * idx_custaddr_city_pin, idx_custaddr_customer (indexes)
--   * customer_addresses table — the table-level UNIQUE constraint
--     uq_customer_address (and its backing index) disappears with the table,
--     as does the BIGSERIAL's customer_addresses_id_seq
--
-- NEVER touches public.bookings, public.customers, or any data. If bookings
-- ever gains an address foreign key (a LATER migration), that FK must be
-- dropped BEFORE running this rollback.
--
-- Idempotence note: IF EXISTS guards make this script safe to re-run; a
-- second run is a harmless no-op.
-- ============================================================================

BEGIN;

DROP INDEX IF EXISTS idx_custaddr_city_pin;
DROP INDEX IF EXISTS idx_custaddr_customer;

DROP TABLE IF EXISTS customer_addresses;

COMMIT;
