-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 001 (create customers)
-- V2 Customer/Address Foundation
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (only if Migration 001 must be reversed):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/001_create_customers.sql
--
-- Removes ONLY the objects created by Migration 001:
--   * idx_customers_email, idx_customers_phone (indexes)
--   * customers table (the BIGSERIAL's sequence bookings-independent
--     customers_id_seq is dropped with the table)
--
-- NEVER touches public.bookings or any booking data. If bookings ever gains
-- a customers foreign key (a LATER migration), that FK must be dropped
-- BEFORE running this rollback.
--
-- Idempotence note: IF EXISTS guards make this script safe to re-run; a
-- second run is a harmless no-op.
-- ============================================================================

BEGIN;

DROP INDEX IF EXISTS idx_customers_email;
DROP INDEX IF EXISTS idx_customers_phone;

DROP TABLE IF EXISTS customers;

COMMIT;
