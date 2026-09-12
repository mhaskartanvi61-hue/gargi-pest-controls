-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 009 (create payments)
--
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/009_create_payments.sql
--
-- Removes: payments table (and its indexes, sequence, and any rows).
-- Never touches: bookings, customers, customer_addresses, services, admins,
-- notifications.
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS payments;

COMMIT;