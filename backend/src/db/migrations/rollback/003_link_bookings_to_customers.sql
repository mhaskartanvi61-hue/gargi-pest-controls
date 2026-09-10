-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 003 (link bookings to customers)
-- V2 Customer/Address Foundation
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (only if Migration 003 must be reversed):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/003_link_bookings_to_customers.sql
--
-- Removes ONLY the schema objects created by Migration 003:
--   * idx_bookings_customer          (index)
--   * bookings_customer_id_fkey      (FK on bookings.customer_id)
--   * bookings.customer_id           (column)
--
-- CUSTOMER ROWS ARE INTENTIONALLY NOT DELETED — KNOWN LIMITATION:
-- Migration 003 derived 7 customer rows from booking data as part of its
-- backfill. After the customer_id link is removed, there is no remaining
-- in-database evidence distinguishing those derived rows from customer
-- records that may have been created independently afterwards (e.g. by a
-- future admin panel). Deleting "all customers" or identity-matching rows
-- could destroy unrelated data, so this rollback deliberately leaves the
-- customers table untouched. Consequence: after rollback, customers may
-- contain rows (currently 7) that are no longer referenced by any booking.
-- If cleanup is ever required, it must be a separately reviewed, manual
-- step after confirming each row's provenance.
--
-- NEVER deletes or modifies booking rows: dropping the nullable customer_id
-- column removes only that column; all V1 snapshot fields remain intact.
--
-- Idempotence note: IF EXISTS guards make this script safe to re-run; a
-- second run is a harmless no-op.
-- ============================================================================

BEGIN;

DROP INDEX IF EXISTS idx_bookings_customer;

ALTER TABLE bookings
    DROP CONSTRAINT IF EXISTS bookings_customer_id_fkey;

ALTER TABLE bookings
    DROP COLUMN IF EXISTS customer_id;

COMMIT;
