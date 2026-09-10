-- ============================================================================
-- Gargi Pest Controls — Migration 005: create services catalog (foundation)
-- V2 Service Catalog Foundation — Migration 5 of the approved plan
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/005_create_services.sql
--
-- Scope (approved plan — nothing more):
--   * Creates table services (id BIGSERIAL PK, code UNIQUE, name UNIQUE,
--     description NULL, is_active DEFAULT true, created_at/updated_at).
--   * Creates exactly one secondary index: idx_services_active (is_active).
--   * Inserts exactly the 9 approved catalog rows (code + name only).
--
-- EXPLICITLY OUT OF SCOPE (later migrations / design stages):
--   * bookings.service_id column, any bookings → services foreign key,
--     any change to bookings.service (values, CHECK constraint, name).
--     The V1 booking service field stays untouched in Migration 005.
--   * slug, category_id, price, GST/tax, duration, image, icon, sort_order,
--     deleted_at, created_by/updated_by, tenant_id, organization_id,
--     service_area_id, technician_id, quotation/payment/booking fields,
--     views, triggers, functions, enums, extra tables or sequences.
--
-- Transaction safety: every step runs inside BEGIN/COMMIT with guard and
-- assertion DO blocks. Any failure raises an exception → full ROLLBACK.
-- This migration must be applied EXACTLY ONCE.
--
-- Rollback: backend/src/db/migrations/rollback/005_create_services.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- GUARDS: abort the whole transaction unless the database is exactly in the
-- post-Migration-004 state. No partial application, no auto-repair.
-- ---------------------------------------------------------------------------
DO $m5_guard$
BEGIN
    -- 1-3. prerequisite tables exist
    IF to_regclass('public.bookings') IS NULL
        OR to_regclass('public.customers') IS NULL
        OR to_regclass('public.customer_addresses') IS NULL THEN
        RAISE EXCEPTION 'GUARD: bookings / customers / customer_addresses missing — apply Migrations 001-004 first.';
    END IF;

    -- 4. bookings.customer_id exists
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.bookings'::regclass
          AND attname = 'customer_id'
          AND NOT attisdropped
    ) THEN
        RAISE EXCEPTION 'GUARD: bookings.customer_id missing — apply Migration 003 first.';
    END IF;

    -- 5. bookings.address_id exists
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.bookings'::regclass
          AND attname = 'address_id'
          AND NOT attisdropped
    ) THEN
        RAISE EXCEPTION 'GUARD: bookings.address_id missing — apply Migration 004 first.';
    END IF;

    -- 6. bookings.service_id must NOT exist yet
    IF EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.bookings'::regclass
          AND attname = 'service_id'
          AND NOT attisdropped
    ) THEN
        RAISE EXCEPTION 'GUARD: bookings.service_id already exists — unexpected partial state. Inspect manually.';
    END IF;

    -- 7. services table must NOT already exist (idempotence protection:
    --    never drop/alter/merge an existing table — stop instead).
    IF to_regclass('public.services') IS NOT NULL THEN
        RAISE EXCEPTION 'GUARD: services table already exists — Migration 005 must be applied exactly once. Inspect manually; nothing was modified.';
    END IF;

    -- Associated objects must not pre-exist either (partial-state protection).
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname IN ('services_pkey', 'uq_services_code', 'uq_services_name'))
        OR EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_services_active') THEN
        RAISE EXCEPTION 'GUARD: services_pkey / uq_services_code / uq_services_name / idx_services_active already exist — unexpected partial state. Inspect manually.';
    END IF;

    -- Exact post-M4 data snapshot: any drift means manual review, not repair.
    IF (SELECT count(*) FROM bookings) <> 13 THEN
        RAISE EXCEPTION 'GUARD: expected 13 bookings, found %. Inspect manually.', (SELECT count(*) FROM bookings);
    END IF;
    IF (SELECT count(*) FROM customers) <> 7 THEN
        RAISE EXCEPTION 'GUARD: expected 7 customers, found %. Inspect manually.', (SELECT count(*) FROM customers);
    END IF;
    IF (SELECT count(*) FROM customer_addresses) <> 9 THEN
        RAISE EXCEPTION 'GUARD: expected 9 customer_addresses, found %. Inspect manually.', (SELECT count(*) FROM customer_addresses);
    END IF;
END
$m5_guard$;

-- ---------------------------------------------------------------------------
-- Step 1: the service catalog table — exactly the approved definition.
-- ---------------------------------------------------------------------------
CREATE TABLE services (
    id              BIGSERIAL PRIMARY KEY,
    code            TEXT NOT NULL,
    name            TEXT NOT NULL,
    description     TEXT NULL,
    is_active       BOOLEAN NOT NULL DEFAULT true,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_services_code UNIQUE (code),
    CONSTRAINT uq_services_name UNIQUE (name)
);

-- ---------------------------------------------------------------------------
-- Step 2: single approved secondary index.
-- ---------------------------------------------------------------------------
CREATE INDEX idx_services_active
    ON services (is_active);

-- ---------------------------------------------------------------------------
-- Step 3: deterministic insert of the 9 approved catalog rows.
-- code + name only; description stays NULL; is_active defaults to true.
-- ---------------------------------------------------------------------------
INSERT INTO services (code, name)
VALUES
    ('general',    'General Pest Control'),
    ('cockroach',  'Cockroach Control'),
    ('termite',    'Termite Control'),
    ('rodent',     'Rodent Control'),
    ('mosquito',   'Mosquito Control'),
    ('ant',        'Ant Control'),
    ('bedbug',     'Bed Bug Control'),
    ('commercial', 'Commercial Pest Control'),
    ('other',      'Other Pest Control');

-- ---------------------------------------------------------------------------
-- POST-APPLY ASSERTIONS: verify the exact catalog state, or roll ALL back.
-- ---------------------------------------------------------------------------
DO $m5_assert$
DECLARE
    svc_count    bigint;
    actual_codes text[];
    actual_names text[];
    mapped_rows  bigint;
BEGIN
    -- Exactly 9 rows.
    SELECT count(*) INTO svc_count FROM services;
    IF svc_count <> 9 THEN
        RAISE EXCEPTION 'ASSERT: services must have exactly 9 rows, found %.', svc_count;
    END IF;

    -- Exactly the 9 approved codes: no missing, no extra, no duplicates.
    -- COLLATE "C" keeps the byte-wise sort order independent of the
    -- database collation (cockroach sorts before commercial either way).
    SELECT array_agg(code ORDER BY code COLLATE "C") INTO actual_codes FROM services;
    IF actual_codes IS DISTINCT FROM
        ARRAY['ant','bedbug','cockroach','commercial','general','mosquito','other','rodent','termite'] THEN
        RAISE EXCEPTION 'ASSERT: services codes mismatch. Found: %', actual_codes;
    END IF;

    -- Exactly the 9 approved names (sorted comparison, byte-wise order).
    SELECT array_agg(name ORDER BY name COLLATE "C") INTO actual_names FROM services;
    IF actual_names IS DISTINCT FROM
        ARRAY['Ant Control','Bed Bug Control','Cockroach Control','Commercial Pest Control',
              'General Pest Control','Mosquito Control','Other Pest Control','Rodent Control','Termite Control'] THEN
        RAISE EXCEPTION 'ASSERT: services names mismatch. Found: %', actual_names;
    END IF;

    -- code → name mapping must match the approved catalog pair-for-pair.
    -- (All 9 codes present + every code paired with its approved name + 9
    -- rows total ⇒ the full mapping is exact.)
    SELECT count(*) INTO mapped_rows
    FROM services s
    JOIN (VALUES
        ('general',    'General Pest Control'),
        ('cockroach',  'Cockroach Control'),
        ('termite',    'Termite Control'),
        ('rodent',     'Rodent Control'),
        ('mosquito',   'Mosquito Control'),
        ('ant',        'Ant Control'),
        ('bedbug',     'Bed Bug Control'),
        ('commercial', 'Commercial Pest Control'),
        ('other',      'Other Pest Control')
    ) AS approved(code, name) ON s.code = approved.code
    WHERE s.name = approved.name;
    IF mapped_rows <> 9 THEN
        RAISE EXCEPTION 'ASSERT: service code→name mapping mismatch — only % of 9 rows match the approved catalog.', mapped_rows;
    END IF;

    -- All 9 active, descriptions NULL, timestamps NOT NULL.
    IF EXISTS (SELECT 1 FROM services WHERE is_active IS DISTINCT FROM true) THEN
        RAISE EXCEPTION 'ASSERT: all services must have is_active = true.';
    END IF;
    IF EXISTS (SELECT 1 FROM services WHERE description IS NOT NULL) THEN
        RAISE EXCEPTION 'ASSERT: all services must have description IS NULL.';
    END IF;
    IF EXISTS (SELECT 1 FROM services WHERE created_at IS NULL OR updated_at IS NULL) THEN
        RAISE EXCEPTION 'ASSERT: created_at / updated_at must be NOT NULL.';
    END IF;

    -- Uniqueness belt-and-braces (also enforced by uq_services_code/name).
    IF (SELECT count(DISTINCT code) FROM services) <> 9
        OR (SELECT count(DISTINCT name) FROM services) <> 9 THEN
        RAISE EXCEPTION 'ASSERT: duplicate code or name detected in services.';
    END IF;
END
$m5_assert$;

-- ---------------------------------------------------------------------------
-- EXISTING DATA INTEGRITY ASSERTIONS: Migration 005 must not touch anything
-- else. Verify the pre-existing state survived unchanged, or roll ALL back.
-- ---------------------------------------------------------------------------
DO $m5_data$
DECLARE
    b_count         bigint;
    c_count         bigint;
    a_count         bigint;
    null_customer   bigint;
    null_address    bigint;
    orphan_customer bigint;
    orphan_address  bigint;
    mismatch        bigint;
    distinct_svc    bigint;
BEGIN
    SELECT count(*) INTO b_count FROM bookings;
    SELECT count(*) INTO c_count FROM customers;
    SELECT count(*) INTO a_count FROM customer_addresses;
    IF b_count <> 13 OR c_count <> 7 OR a_count <> 9 THEN
        RAISE EXCEPTION 'ASSERT: post-M5 counts wrong — bookings=% customers=% customer_addresses=% (expected 13/7/9).', b_count, c_count, a_count;
    END IF;

    -- Booking service values unchanged: every value must stay inside the V1
    -- domain AND the observed distinct set must be exactly the pre-M5 set
    -- {general, cockroach, rodent} (the only values ever inserted; the full
    -- V1 domain is wider but the remaining values have no booking rows).
    IF EXISTS (SELECT 1 FROM bookings
               WHERE service NOT IN ('general','cockroach','termite','rodent','mosquito','ant','bedbug','commercial','other')) THEN
        RAISE EXCEPTION 'ASSERT: booking service values outside the V1 domain detected.';
    END IF;
    SELECT count(*) INTO distinct_svc FROM (SELECT DISTINCT service FROM bookings) d;
    IF distinct_svc <> 3 THEN
        RAISE EXCEPTION 'ASSERT: booking service values changed — expected exactly 3 distinct values (general, cockroach, rodent), found %.', distinct_svc;
    END IF;
    IF EXISTS (SELECT 1 FROM bookings WHERE service NOT IN ('general','cockroach','rodent')) THEN
        RAISE EXCEPTION 'ASSERT: booking service values changed — unexpected value outside {general, cockroach, rodent}.';
    END IF;

    -- Customer links: 13 non-null, 0 orphans.
    SELECT count(*) INTO null_customer FROM bookings WHERE customer_id IS NULL;
    SELECT count(*) INTO orphan_customer FROM bookings b
        LEFT JOIN customers c ON c.id = b.customer_id
        WHERE b.customer_id IS NOT NULL AND c.id IS NULL;
    IF null_customer <> 0 OR orphan_customer <> 0 THEN
        RAISE EXCEPTION 'ASSERT: customer links broken — null=% orphans=%.', null_customer, orphan_customer;
    END IF;

    -- Address links: 13 non-null, 0 orphans, same customer on both sides.
    SELECT count(*) INTO null_address FROM bookings WHERE address_id IS NULL;
    SELECT count(*) INTO orphan_address FROM bookings b
        LEFT JOIN customer_addresses ca ON ca.id = b.address_id
        WHERE b.address_id IS NOT NULL AND ca.id IS NULL;
    SELECT count(*) INTO mismatch FROM bookings b
        JOIN customer_addresses ca ON ca.id = b.address_id
        WHERE ca.customer_id <> b.customer_id;
    IF null_address <> 0 OR orphan_address <> 0 OR mismatch <> 0 THEN
        RAISE EXCEPTION 'ASSERT: address links broken — null=% orphans=% cross-customer-mismatches=%.', null_address, orphan_address, mismatch;
    END IF;
END
$m5_data$;

COMMIT;
