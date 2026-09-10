-- ============================================================================
-- Gargi Pest Controls — Migration 004: link bookings to customer addresses
-- V2 Customer/Address Foundation — Migration 4 of the approved plan
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/004_link_bookings_to_addresses.sql
--
-- Scope (approved plan — nothing more):
--   * Adds nullable bookings.address_id BIGINT (NOT NOT NULL in M4).
--   * Derives ONE customer_addresses row per distinct address identity:
--     bookings.customer_id + trim(address) + trim(pincode), with
--     locality/city taken from the booking snapshot (guarded to be
--     consistent within each group). trim() of surrounding whitespace only —
--     no lowercasing, no punctuation changes, no geocoding, no inference.
--   * Links every existing booking to exactly one address row that belongs
--     to the SAME customer as bookings.customer_id.
--   * Adds FK bookings_address_id_fkey -> customer_addresses(id)
--     ON DELETE RESTRICT, only AFTER in-transaction assertions pass.
--   * Adds index idx_bookings_address ON bookings(address_id).
--
-- Never touched: bookings snapshot fields, bookings.customer_id, customers
-- rows, service_id, organizations, status_history, schema.sql, V1-baseline.
--
-- Rollback: backend/src/db/migrations/rollback/004_link_bookings_to_addresses.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- GUARDS: abort the whole transaction if state is not exactly as expected.
-- ---------------------------------------------------------------------------
DO $m4_guard$
BEGIN
    IF to_regclass('public.customers') IS NULL OR to_regclass('public.customer_addresses') IS NULL THEN
        RAISE EXCEPTION 'GUARD: customers / customer_addresses missing — apply Migrations 001/002 first.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'bookings'::regclass
          AND attname = 'address_id'
          AND NOT attisdropped
    ) THEN
        RAISE EXCEPTION 'GUARD: bookings.address_id already exists — migration appears applied or partially applied. Inspect before rerunning.';
    END IF;

    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bookings_address_id_fkey') THEN
        RAISE EXCEPTION 'GUARD: constraint bookings_address_id_fkey already exists.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'idx_bookings_address'
    ) THEN
        RAISE EXCEPTION 'GUARD: index idx_bookings_address already exists.';
    END IF;

    IF (SELECT count(*) FROM customer_addresses) <> 0 THEN
        RAISE EXCEPTION 'GUARD: customer_addresses is not empty (% rows) — refusing to auto-derive addresses. Inspect manually.',
            (SELECT count(*) FROM customer_addresses);
    END IF;

    IF (SELECT count(*) FROM bookings) <> 13 THEN
        RAISE EXCEPTION 'GUARD: expected 13 bookings, found %. Inspect manually.', (SELECT count(*) FROM bookings);
    END IF;

    IF EXISTS (SELECT 1 FROM bookings WHERE customer_id IS NULL) THEN
        RAISE EXCEPTION 'GUARD: unlinked bookings present — apply/verify Migration 003 first.';
    END IF;

    -- Every pincode must still be a 6-digit code after surrounding-trim.
    IF EXISTS (
        SELECT 1 FROM bookings WHERE trim(pincode) !~ '^[0-9]{6}$'
    ) THEN
        RAISE EXCEPTION 'GUARD: at least one booking pincode is not 6 digits. Aborting.';
    END IF;

    -- Ambiguity guard: within one (customer, address, pincode) group the
    -- locality and city must be unique, otherwise the derived address row
    -- would silently pick one variant and hide a conflict.
    IF EXISTS (
        SELECT 1
        FROM bookings
        GROUP BY customer_id, trim(address), trim(pincode)
        HAVING count(DISTINCT trim(locality)) > 1
            OR count(DISTINCT trim(city)) > 1
    ) THEN
        RAISE EXCEPTION 'GUARD: ambiguous address — same customer/address/pincode with differing locality or city. Manual review required. Aborting.';
    END IF;
END
$m4_guard$;

-- ---------------------------------------------------------------------------
-- Step 1: add the nullable link column (no NOT NULL in Migration 4).
-- ---------------------------------------------------------------------------
ALTER TABLE bookings
    ADD COLUMN IF NOT EXISTS address_id BIGINT;

-- ---------------------------------------------------------------------------
-- Step 2: create exactly ONE customer_addresses row per distinct address
-- group, in deterministic order. Distinct ON is safe because the guards
-- proved locality/city are unique within each group.
-- ---------------------------------------------------------------------------
INSERT INTO customer_addresses
    (customer_id, label, address_line1, locality, city, pincode,
     is_default, property_type, access_notes)
SELECT DISTINCT ON (b.customer_id, trim(b.address), trim(b.pincode))
    b.customer_id,
    NULL,
    trim(b.address),
    trim(b.locality),
    trim(b.city),
    trim(b.pincode),
    false,
    NULL,
    NULL
FROM bookings b
ORDER BY
    b.customer_id,
    trim(b.address),
    trim(b.pincode),
    trim(b.locality),
    trim(b.city);

-- ---------------------------------------------------------------------------
-- Step 3: link every booking to its derived address by exact identity
-- (same customer + trimmed address + trimmed pincode). Only address_id is
-- written; snapshot fields and customer_id are untouched.
-- ---------------------------------------------------------------------------
UPDATE bookings b
SET address_id = ca.id
FROM customer_addresses ca
WHERE ca.customer_id = b.customer_id
  AND ca.address_line1 = trim(b.address)
  AND ca.pincode = trim(b.pincode);

-- ---------------------------------------------------------------------------
-- Step 4: assertions — mapping must be total, unique, same-customer and
-- closed (no extra rows), or ALL is rolled back.
-- ---------------------------------------------------------------------------
DO $m4_assert$
DECLARE
    null_links     bigint;
    orphan_links   bigint;
    wrong_customer bigint;
    total_bookings bigint;
    linked_bookings bigint;
    address_rows   bigint;
    expected_rows  bigint;
BEGIN
    SELECT count(*) INTO null_links FROM bookings WHERE address_id IS NULL;
    IF null_links > 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) still without address_id.', null_links;
    END IF;

    SELECT count(*) INTO orphan_links
    FROM bookings b
    WHERE NOT EXISTS (SELECT 1 FROM customer_addresses ca WHERE ca.id = b.address_id);
    IF orphan_links > 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) reference a non-existent address.', orphan_links;
    END IF;

    SELECT count(*) INTO wrong_customer
    FROM bookings b
    JOIN customer_addresses ca ON ca.id = b.address_id
    WHERE ca.customer_id <> b.customer_id;
    IF wrong_customer > 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) linked to an address of a different customer.', wrong_customer;
    END IF;

    SELECT count(*) INTO total_bookings FROM bookings;
    SELECT count(*) INTO linked_bookings FROM bookings WHERE address_id IS NOT NULL;
    IF total_bookings <> 13 OR linked_bookings <> 13 THEN
        RAISE EXCEPTION 'ASSERT: expected 13 linked bookings, found % of %.', linked_bookings, total_bookings;
    END IF;

    -- Closure: the table must contain exactly the derived groups, nothing more.
    SELECT count(*) INTO address_rows FROM customer_addresses;
    SELECT count(*) INTO expected_rows FROM (
        SELECT DISTINCT customer_id, trim(address), trim(pincode) FROM bookings
    ) g;
    IF address_rows <> expected_rows THEN
        RAISE EXCEPTION 'ASSERT: customer_addresses has % rows but bookings imply exactly % groups.', address_rows, expected_rows;
    END IF;
END
$m4_assert$;

-- ---------------------------------------------------------------------------
-- Step 5: FK only after the mapping is proven valid. ON DELETE RESTRICT:
-- an address referenced by bookings must never be silently deleted.
-- ---------------------------------------------------------------------------
ALTER TABLE bookings
    ADD CONSTRAINT bookings_address_id_fkey
    FOREIGN KEY (address_id)
    REFERENCES customer_addresses (id)
    ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- Step 6: lookup index for admin queries joining bookings to addresses.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_bookings_address
    ON bookings (address_id);

COMMIT;
