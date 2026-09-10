-- ============================================================================
-- Gargi Pest Controls — Migration 006: link bookings to services catalog
-- V2 Service Catalog Foundation — Migration 6 of the approved plan
-- Target: PostgreSQL 18.x — database gargi_pest_controls
--
-- Applied MANUALLY (no migration runner exists by design):
--   psql "$DATABASE_URL" -f backend/src/db/migrations/006_link_bookings_to_services.sql
--
-- Scope (approved plan — nothing more):
--   * Adds nullable bookings.service_id BIGINT (no NOT NULL, no default).
--   * Backfills service_id = services.id using EXACT equality
--     bookings.service = services.code (no trim/lowercase/inference).
--   * Adds FK bookings_service_id_fkey -> services(id) ON DELETE RESTRICT,
--     only AFTER in-transaction backfill assertions pass.
--   * Adds index idx_bookings_service ON bookings(service_id).
--
-- The legacy bookings.service TEXT field, its V1 CHECK constraint
-- (bookings_service_check) and every existing booking value are preserved
-- untouched. bookings.service becomes a V1 snapshot/compatibility field.
--
-- Never touched: customers, customer_addresses, services rows, booking
-- snapshot fields, status, addresses, pricing, categories, service areas.
--
-- Transaction safety: every step runs inside BEGIN/COMMIT with guard and
-- assertion DO blocks. Any failure raises an exception → full ROLLBACK.
-- This migration must be applied EXACTLY ONCE.
--
-- Rollback: backend/src/db/migrations/rollback/006_link_bookings_to_services.sql
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- GUARDS: abort the whole transaction unless the database is exactly in the
-- post-Migration-005 state. No partial application, no auto-repair.
-- ---------------------------------------------------------------------------
DO $m6_guard$
DECLARE
    unmatched        bigint;
    ambiguous        bigint;
    dist_bad         bigint;
    distinct_codes   bigint;
    mapped_services  bigint;
BEGIN
    -- 1-2. prerequisite tables exist
    IF to_regclass('public.bookings') IS NULL
        OR to_regclass('public.services') IS NULL THEN
        RAISE EXCEPTION 'GUARD: bookings / services missing — apply Migrations 001-005 first.';
    END IF;

    -- 3-5. prerequisite booking columns exist
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.bookings'::regclass
          AND attname IN ('customer_id', 'address_id', 'service')
          AND NOT attisdropped
    ) OR (SELECT count(*) FROM pg_attribute
          WHERE attrelid = 'public.bookings'::regclass
            AND attname IN ('customer_id', 'address_id', 'service')
            AND NOT attisdropped) <> 3 THEN
        RAISE EXCEPTION 'GUARD: bookings.customer_id / address_id / service missing — apply Migrations 003/004 first.';
    END IF;

    -- 6. bookings.service_id must NOT exist yet
    IF EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.bookings'::regclass
          AND attname = 'service_id'
          AND NOT attisdropped
    ) THEN
        RAISE EXCEPTION 'GUARD: bookings.service_id already exists — migration appears applied or partially applied. Inspect before rerunning.';
    END IF;

    -- Associated objects must not pre-exist either (partial-state protection).
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bookings_service_id_fkey') THEN
        RAISE EXCEPTION 'GUARD: constraint bookings_service_id_fkey already exists.';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'idx_bookings_service') THEN
        RAISE EXCEPTION 'GUARD: index idx_bookings_service already exists.';
    END IF;

    -- Exact post-M5 data snapshot: any drift means manual review, not repair.
    IF (SELECT count(*) FROM bookings) <> 13 THEN
        RAISE EXCEPTION 'GUARD: expected 13 bookings, found %. Inspect manually.', (SELECT count(*) FROM bookings);
    END IF;
    IF (SELECT count(*) FROM customers) <> 7 THEN
        RAISE EXCEPTION 'GUARD: expected 7 customers, found %. Inspect manually.', (SELECT count(*) FROM customers);
    END IF;
    IF (SELECT count(*) FROM customer_addresses) <> 9 THEN
        RAISE EXCEPTION 'GUARD: expected 9 customer_addresses, found %. Inspect manually.', (SELECT count(*) FROM customer_addresses);
    END IF;

    -- 7. services must contain exactly the 9 approved codes.
    IF (SELECT count(*) FROM services) <> 9 THEN
        RAISE EXCEPTION 'GUARD: services must have exactly 9 rows, found %. Inspect manually.', (SELECT count(*) FROM services);
    END IF;
    IF (SELECT array_agg(code ORDER BY code COLLATE "C") FROM services)
        IS DISTINCT FROM
        ARRAY['ant','bedbug','cockroach','commercial','general','mosquito','other','rodent','termite'] THEN
        RAISE EXCEPTION 'GUARD: services codes differ from the approved catalog. Inspect manually.';
    END IF;
    -- code → name mapping must match the approved catalog pair-for-pair.
    SELECT count(*) INTO mapped_services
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
    IF mapped_services <> 9 THEN
        RAISE EXCEPTION 'GUARD: services code→name mapping differs from the approved catalog. Inspect manually.';
    END IF;

    -- 8. every booking must have exactly one exact service-code match.
    SELECT count(*) INTO ambiguous FROM (
        SELECT b.id, count(s.id) AS mc
        FROM bookings b LEFT JOIN services s ON s.code = b.service
        GROUP BY b.id
        HAVING count(s.id) <> 1
    ) bad;
    IF ambiguous <> 0 THEN
        RAISE EXCEPTION 'GUARD: % booking(s) have zero or multiple exact service matches — no trim/lowercase/inference permitted. Inspect manually.', ambiguous;
    END IF;

    -- 9. no unexpected service values (full V1 domain check).
    IF EXISTS (SELECT 1 FROM bookings
               WHERE service NOT IN ('general','cockroach','termite','rodent','mosquito','ant','bedbug','commercial','other')) THEN
        RAISE EXCEPTION 'GUARD: booking service value(s) outside the V1 domain detected. Inspect manually.';
    END IF;

    -- Currently-observed legacy distribution must be exactly
    -- {general: 7, cockroach: 4, rodent: 2}.
    SELECT count(*) INTO dist_bad
    FROM (
        SELECT service, count(*) AS cnt FROM bookings GROUP BY service
    ) d
    JOIN (VALUES ('general', 7), ('cockroach', 4), ('rodent', 2)) AS e(code, cnt)
        ON d.service = e.code
    WHERE d.cnt <> e.cnt;
    SELECT count(*) INTO distinct_codes FROM (SELECT DISTINCT service FROM bookings) x;
    IF dist_bad <> 0 OR distinct_codes <> 3 THEN
        RAISE EXCEPTION 'GUARD: booking service distribution differs from the observed snapshot (general=7, cockroach=4, rodent=2). Inspect manually.';
    END IF;
END
$m6_guard$;

-- ---------------------------------------------------------------------------
-- Step 1: add the nullable link column. No NOT NULL, no default in M6.
-- The legacy bookings.service column is NOT touched.
-- ---------------------------------------------------------------------------
ALTER TABLE bookings
    ADD COLUMN service_id BIGINT;

-- ---------------------------------------------------------------------------
-- Step 2: backfill service_id from the existing booking service value using
-- EXACT equality bookings.service = services.code. No normalization.
-- ---------------------------------------------------------------------------
UPDATE bookings b
SET service_id = s.id
FROM services s
WHERE s.code = b.service;

-- ---------------------------------------------------------------------------
-- Step 3: backfill assertions — total, non-null, orphan-free, code-faithful.
-- ---------------------------------------------------------------------------
DO $m6_backfill_assert$
DECLARE
    b_count      bigint;
    null_links   bigint;
    orphan_links bigint;
    wrong_code   bigint;
    bad_match    bigint;
BEGIN
    SELECT count(*) INTO b_count FROM bookings;
    IF b_count <> 13 THEN
        RAISE EXCEPTION 'ASSERT: expected 13 bookings after backfill, found %.', b_count;
    END IF;

    SELECT count(*) INTO null_links FROM bookings WHERE service_id IS NULL;
    IF null_links <> 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) still without service_id.', null_links;
    END IF;

    SELECT count(*) INTO orphan_links
    FROM bookings b
    WHERE NOT EXISTS (SELECT 1 FROM services s WHERE s.id = b.service_id);
    IF orphan_links <> 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) reference a non-existent service.', orphan_links;
    END IF;

    -- bookings.service_id = services.id AND services.code = bookings.service.
    SELECT count(*) INTO wrong_code
    FROM bookings b
    JOIN services s ON s.id = b.service_id
    WHERE s.code <> b.service;
    IF wrong_code <> 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) linked to a service whose code differs from bookings.service.', wrong_code;
    END IF;

    -- Exactly one matching service record per booking (exact code match).
    SELECT count(*) INTO bad_match FROM (
        SELECT b.id, count(s.id) AS mc
        FROM bookings b LEFT JOIN services s ON s.code = b.service
        GROUP BY b.id
        HAVING count(s.id) <> 1
    ) x;
    IF bad_match <> 0 THEN
        RAISE EXCEPTION 'ASSERT: % booking(s) without exactly one matching service record.', bad_match;
    END IF;
END
$m6_backfill_assert$;

-- ---------------------------------------------------------------------------
-- Step 4: FK only after the backfill is proven valid. ON DELETE RESTRICT:
-- a service referenced by bookings must never be silently deleted.
-- No CASCADE, no SET NULL.
-- ---------------------------------------------------------------------------
ALTER TABLE bookings
    ADD CONSTRAINT bookings_service_id_fkey
    FOREIGN KEY (service_id)
    REFERENCES services (id)
    ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- Step 5: lookup index for admin queries joining bookings to services.
-- ---------------------------------------------------------------------------
CREATE INDEX idx_bookings_service
    ON bookings (service_id);

-- ---------------------------------------------------------------------------
-- Step 6: final assertions — schema shape and existing data integrity —
-- or ALL is rolled back.
-- ---------------------------------------------------------------------------
DO $m6_final_assert$
DECLARE
    fk_count        bigint;
    fk_bad_rule     bigint;
    src_att         text;
    ref_att         text;
    idx_count       bigint;
    svc_count       bigint;
    b_count         bigint;
    c_count         bigint;
    a_count         bigint;
    null_customer   bigint;
    null_address    bigint;
    orphan_customer bigint;
    orphan_address  bigint;
    mismatch        bigint;
    distinct_svc    bigint;
    mapped_services bigint;
BEGIN
    -- FK exists, references services(id), delete rule = RESTRICT (r).
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'bookings_service_id_fkey'
          AND contype = 'f'
          AND conrelid = 'public.bookings'::regclass
          AND confrelid = 'public.services'::regclass
          AND confdeltype = 'r'
    ) THEN
        RAISE EXCEPTION 'ASSERT: FK bookings_service_id_fkey -> services(id) ON DELETE RESTRICT not found.';
    END IF;

    -- FK columns: source = bookings.service_id, referenced = services.id.
    SELECT a.attname INTO src_att
    FROM pg_constraint con
    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
    WHERE con.conname = 'bookings_service_id_fkey';
    SELECT a.attname INTO ref_att
    FROM pg_constraint con
    JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = con.confkey[1]
    WHERE con.conname = 'bookings_service_id_fkey';
    IF src_att IS DISTINCT FROM 'service_id' OR ref_att IS DISTINCT FROM 'id' THEN
        RAISE EXCEPTION 'ASSERT: FK column mismatch — source=% referenced=% (expected service_id/id).', src_att, ref_att;
    END IF;

    -- bookings must now have exactly 3 FKs, all ON DELETE RESTRICT.
    SELECT count(*) INTO fk_count FROM pg_constraint
    WHERE conrelid = 'public.bookings'::regclass AND contype = 'f';
    SELECT count(*) INTO fk_bad_rule FROM pg_constraint
    WHERE conrelid = 'public.bookings'::regclass AND contype = 'f' AND confdeltype <> 'r';
    IF fk_count <> 3 OR fk_bad_rule <> 0 THEN
        RAISE EXCEPTION 'ASSERT: bookings must have exactly 3 FKs all ON DELETE RESTRICT — found % with % non-RESTRICT.', fk_count, fk_bad_rule;
    END IF;

    -- Index exists on bookings(service_id).
    SELECT count(*) INTO idx_count FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'idx_bookings_service'
      AND indexdef LIKE '%bookings USING btree (service_id)%';
    IF idx_count <> 1 THEN
        RAISE EXCEPTION 'ASSERT: index idx_bookings_service ON bookings(service_id) not found.';
    END IF;

    -- service_id must remain nullable with no default.
    IF (SELECT attnotnull FROM pg_attribute
        WHERE attrelid = 'public.bookings'::regclass AND attname = 'service_id') THEN
        RAISE EXCEPTION 'ASSERT: bookings.service_id must remain nullable in Migration 006.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_attrdef
        WHERE adrelid = 'public.bookings'::regclass
          AND adnum = (SELECT attnum FROM pg_attribute
                       WHERE attrelid = 'public.bookings'::regclass AND attname = 'service_id')
    ) THEN
        RAISE EXCEPTION 'ASSERT: bookings.service_id must have no default in Migration 006.';
    END IF;

    -- Row counts unchanged.
    SELECT count(*) INTO b_count FROM bookings;
    SELECT count(*) INTO c_count FROM customers;
    SELECT count(*) INTO a_count FROM customer_addresses;
    SELECT count(*) INTO svc_count FROM services;
    IF b_count <> 13 OR c_count <> 7 OR a_count <> 9 OR svc_count <> 9 THEN
        RAISE EXCEPTION 'ASSERT: post-M6 counts wrong — bookings=% customers=% customer_addresses=% services=% (expected 13/7/9/9).', b_count, c_count, a_count, svc_count;
    END IF;

    -- Services catalog unchanged: exact codes, names, mapping, active, NULL desc.
    IF (SELECT array_agg(code ORDER BY code COLLATE "C") FROM services)
        IS DISTINCT FROM
        ARRAY['ant','bedbug','cockroach','commercial','general','mosquito','other','rodent','termite'] THEN
        RAISE EXCEPTION 'ASSERT: services codes changed during Migration 006.';
    END IF;
    IF (SELECT array_agg(name ORDER BY name COLLATE "C") FROM services)
        IS DISTINCT FROM
        ARRAY['Ant Control','Bed Bug Control','Cockroach Control','Commercial Pest Control',
              'General Pest Control','Mosquito Control','Other Pest Control','Rodent Control','Termite Control'] THEN
        RAISE EXCEPTION 'ASSERT: services names changed during Migration 006.';
    END IF;
    SELECT count(*) INTO mapped_services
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
    WHERE s.name = approved.name AND s.is_active AND s.description IS NULL;
    IF mapped_services <> 9 THEN
        RAISE EXCEPTION 'ASSERT: services rows were modified during Migration 006 (mapping/active/description).';
    END IF;

    -- Legacy bookings.service values unchanged: exactly {general, cockroach, rodent},
    -- all inside the V1 domain.
    IF EXISTS (SELECT 1 FROM bookings
               WHERE service NOT IN ('general','cockroach','termite','rodent','mosquito','ant','bedbug','commercial','other')) THEN
        RAISE EXCEPTION 'ASSERT: booking service values outside the V1 domain detected after backfill.';
    END IF;
    SELECT count(*) INTO distinct_svc FROM (SELECT DISTINCT service FROM bookings) d;
    IF distinct_svc <> 3 THEN
        RAISE EXCEPTION 'ASSERT: booking service values changed — expected 3 distinct values (general, cockroach, rodent), found %.', distinct_svc;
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
$m6_final_assert$;

COMMIT;
