-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 007 (create admins table)
--
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/007_create_admins.sql
--
-- Removes: admins table (and uq_admins_username, idx_admins_active,
--          the admins_id_seq sequence, and any admin account rows).
-- Never touches: bookings, customers, customer_addresses, services.
--
-- WARNING: dropping admins deletes all admin accounts. Re-provision with
--   node backend/scripts/create-admin.js <username>
-- after running this rollback.
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS admins;

COMMIT;
