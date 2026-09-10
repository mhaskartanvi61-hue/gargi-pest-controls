-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 004 (link bookings to addresses)
-- V2 Customer/Address Foundation
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (only if Migration 004 must be reversed):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/004_link_bookings_to_addresses.sql
--
-- Removes ONLY the schema objects created by Migration 004:
--   * idx_bookings_address          (index)
--   * bookings_address_id_fkey      (FK on bookings.address_id)
--   * bookings.address_id           (column)
--
-- CUSTOMER_ADDRESSES ROWS ARE INTENTIONALLY NOT DELETED — KNOWN LIMITATION:
-- Migration 004 derived 9 address rows from booking data as part of its
-- backfill. After the address_id link is removed, there is no remaining
-- in-database evidence distinguishing those derived rows from address
-- records that may have been created independently afterwards (e.g. via a
-- future customer portal or admin panel). Deleting "all customer_addresses"
-- or identity-matching rows could destroy unrelated data, so this rollback
-- deliberately leaves the customer_addresses table untouched. Consequence:
-- after rollback, customer_addresses may contain rows (currently 9) that
-- are no longer referenced by any booking. If cleanup is ever required, it
-- must be a separately reviewed, manual step after confirming each row's
-- provenance.
--
-- NEVER deletes or modifies booking rows or customer rows: dropping the
-- nullable address_id column removes only that column; all V1 snapshot
-- fields and the customer_id link from Migration 003 remain intact.
--
-- Idempotence note: IF EXISTS guards make this script safe to re-run; a
-- second run is a harmless no-op.
-- ============================================================================

BEGIN;

DROP INDEX IF EXISTS idx_bookings_address;

ALTER TABLE bookings
    DROP CONSTRAINT IF EXISTS bookings_address_id_fkey;

ALTER TABLE bookings
    DROP COLUMN IF EXISTS address_id;

COMMIT;
