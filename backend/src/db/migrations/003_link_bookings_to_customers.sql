-- ============================================================================
-- Gargi Pest Controls — Migration 003: link bookings to customers
-- V2 Customer/Address Foundation — Migration 3 of the approved plan
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/003_link_bookings_to_customers.sql
--
-- Scope (approved plan — nothing more):
--   * Adds nullable bookings.customer_id BIGINT (NOT NOT NULL in M3).
--   * Backfills customer_id for existing bookings by deriving ONE customer
--     per composite identity: canonical 10-digit phone + lower(trim(email)).
--   * Adds FK bookings_customer_id_fkey -> customers(id) ON DELETE RESTRICT,
--     only AFTER in-transaction assertions prove the mapping is complete.
--   * Adds index idx_bookings_customer ON bookings(customer_id).
--
-- Snapshot fields (name, phone, email, address, locality, city, pincode,
-- preferred_date, preferred_time, message, status, created_at, updated_at)
-- are NEVER written by this migration — only the new customer_id column is.
--
-- Phone normalization matches the backend behaviour:
--   strip spaces/hyphens, then strip a leading "+91" or "0"  ->  10 digits.
--   (Bookings 8/10/11 store "+919876543210"; canonical form is 9876543210.)
--
-- Rollback: backend/src/db/migrations/rollback/003_link_bookings_to_customers.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- GUARDS: abort the whole transaction if state is not exactly as expected.
-- No partial application is possible; any failure rolls everything back.
-- ---------------------------------------------------------------------------
DO $m3_guard$
BEGIN
    IF to_regclass('public.customers') IS NULL THEN
        RAISE EXCEPTION 'GUARD: customers table missing — apply Migration 001 first.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'bookings'::regclass
          AND attname = 'customer_id'
          AND NOT attisdropped
    ) THEN
        RAISE EXCEPTION 'GUARD: bookings.customer_id already exists — migration appears applied or partially applied. Inspect before rerunning.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'bookings_customer_id_fkey'
    ) THEN
        RAISE EXCEPTION 'GUARD: constraint bookings_customer_id_fkey already exists.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'idx_bookings_customer'
    ) THEN
        RAISE EXCEPTION 'GUARD: index idx_bookings_customer already exists.';
    END IF;

    IF (SELECT count(*) FROM customers) <> 0 THEN
        RAISE EXCEPTION 'GUARD: customers is not empty (% rows) — refusing to auto-derive identities. Inspect manually.',
            (SELECT count(*) FROM customers);
    END IF;

    -- Every booking phone must normalize to a valid 10-digit Indian mobile.
    IF EXISTS (
        SELECT 1 FROM bookings
        WHERE regexp_replace(regexp_replace(phone, '[ -]', '', 'g'), '^(\+91|0)', '') !~ '^[6-9][0-9]{9}$'
    ) THEN
        RAISE EXCEPTION 'GUARD: at least one booking phone does not normalize to a 10-digit Indian mobile. Aborting.';
    END IF;

    -- Every composite identity group must carry exactly one distinct name,
    -- otherwise the derived customer full_name would be ambiguous.
    IF EXISTS (
        SELECT 1 FROM (
            SELECT regexp_replace(regexp_replace(phone, '[ -]', '', 'g'), '^(\+91|0)', '') AS np,
                   lower(trim(email)) AS ne
            FROM bookings
            GROUP BY 1, 2
            HAVING count(DISTINCT name) > 1
        ) ambiguous
    ) THEN
        RAISE EXCEPTION 'GUARD: ambiguous identity — same canonical phone + email with different names. Manual review required. Aborting.';
    END IF;
END
$m3_guard$;

-- ---------------------------------------------------------------------------
-- Step 1: add the nullable link column (no NOT NULL in Migration 3).
-- ---------------------------------------------------------------------------
ALTER TABLE bookings
    ADD COLUMN IF NOT EXISTS customer_id BIGINT;

-- ---------------------------------------------------------------------------
-- Step 2: create exactly ONE customer per composite identity, in
-- deterministic (canonical phone, email) order so ids are auditable.
-- Guards above proved: names are unique per group, phones normalize.
-- ---------------------------------------------------------------------------
INSERT INTO customers (customer_type, full_name, phone, email, notes)
SELECT
    'residential',
    min(name),
    min(regexp_replace(regexp_replace(phone, '[ -]', '', 'g'), '^(\+91|0)', '')),
    min(lower(trim(email))),
    NULL
FROM bookings
GROUP BY
    regexp_replace(regexp_replace(phone, '[ -]', '', 'g'), '^(\+91|0)', ''),
    lower(trim(email))
ORDER BY
    min(regexp_replace(regexp_replace(phone, '[ -]', '', 'g'), '^(\+91|0)', '')),
    min(lower(trim(email)));

-- ---------------------------------------------------------------------------
-- Step 3: link every booking to its derived customer by exact identity.
-- Only the customer_id column is written; snapshot fields are untouched.
-- ---------------------------------------------------------------------------
UPDATE bookings b
SET customer_id = c.id
FROM customers c
WHERE c.customer_type = 'residential'
  AND c.phone = regexp_replace(regexp_replace(b.phone, '[ -]', '', 'g'), '^(\+91|0)', '')
  AND c.email = lower(trim(b.email));

-- ---------------------------------------------------------------------------
-- Step 4: assertions — mapping must be total, unique and valid, or ALL is
-- rolled back.
-- ---------------------------------------------------------------------------
DO $m3_assert$
DECLARE
    null_links   bigint;
    multi_links  bigint;
    orphan_links bigint;
BEGIN
    SELECT count(*) INTO null_links FROM bookings WHERE customer_id IS NULL;
    IF null_links > 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) still without customer_id.', null_links;
    END IF;

    SELECT count(*) INTO multi_links FROM (
        SELECT b.id
        FROM bookings b
        JOIN customers c
          ON c.customer_type = 'residential'
         AND c.phone = regexp_replace(regexp_replace(b.phone, '[ -]', '', 'g'), '^(\+91|0)', '')
         AND c.email = lower(trim(b.email))
        GROUP BY b.id
        HAVING count(*) > 1
    ) multi;
    IF multi_links > 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) match more than one customer.', multi_links;
    END IF;

    SELECT count(*) INTO orphan_links
    FROM bookings b
    WHERE NOT EXISTS (SELECT 1 FROM customers c WHERE c.id = b.customer_id);
    IF orphan_links > 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) reference a non-existent customer.', orphan_links;
    END IF;
END
$m3_assert$;

-- ---------------------------------------------------------------------------
-- Step 5: FK only after the mapping is proven valid. ON DELETE RESTRICT:
-- a customer referenced by bookings must never be silently deleted.
-- ---------------------------------------------------------------------------
ALTER TABLE bookings
    ADD CONSTRAINT bookings_customer_id_fkey
    FOREIGN KEY (customer_id)
    REFERENCES customers (id)
    ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- Step 6: lookup index for admin queries joining bookings to customers.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_bookings_customer
    ON bookings (customer_id);

COMMIT;
