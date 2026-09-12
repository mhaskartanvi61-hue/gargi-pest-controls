-- ============================================================================
-- Gargi Pest Controls — Rollback for Migration 008 (create notifications)
--
--   psql "$DATABASE_URL" -f backend/src/db/migrations/rollback/008_create_notifications.sql
--
-- Removes: notifications table (and its index, sequence, and any rows).
-- Never touches: bookings, customers, customer_addresses, services, admins.
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS notifications;

COMMIT;