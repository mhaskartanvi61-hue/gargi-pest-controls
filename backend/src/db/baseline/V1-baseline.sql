-- ============================================================================
-- Gargi Pest Controls
-- V1 database baseline
-- PostgreSQL 18.6
-- Baseline date: 2026-09-10
--
-- This file is a REFERENCE SNAPSHOT of the V1 schema as it exists in the
-- live `gargi_pest_controls` database. It is NOT an automatically executed
-- migration and is never run by the application. The canonical (and only
-- manually applied) schema remains backend/src/db/schema.sql.
--
-- Contents (complete V1 schema — one table, no foreign keys):
--   * public.bookings  (15 columns, 4 CHECK constraints, 1 primary key)
--   * Indexes: bookings_pkey, idx_bookings_status_created, idx_bookings_email
--   * Sequence: bookings_id_seq (bigint) — implied by BIGSERIAL on bookings.id
-- ============================================================================

CREATE TABLE IF NOT EXISTS bookings (
    id              BIGSERIAL PRIMARY KEY,
    name            TEXT        NOT NULL,
    phone           TEXT        NOT NULL,
    email           TEXT        NOT NULL,
    service         TEXT        NOT NULL
                    CHECK (service IN ('general','cockroach','termite','rodent','mosquito','ant','bedbug','commercial','other')),
    address         TEXT        NOT NULL,
    locality        TEXT        NOT NULL,
    city            TEXT        NOT NULL,
    pincode         CHAR(6)     NOT NULL
                    CHECK (pincode ~ '^[0-9]{6}$'),
    preferred_date  DATE        NOT NULL,
    preferred_time  TEXT        NOT NULL
                    CHECK (preferred_time IN ('morning','midday','afternoon','evening','flexible')),
    message         TEXT        NOT NULL,
    status          TEXT        NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','confirmed','completed','cancelled')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Future admin queries will typically filter by status and recency.
CREATE INDEX IF NOT EXISTS idx_bookings_status_created
    ON bookings (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bookings_email
    ON bookings (email);

-- ---------------------------------------------------------------------------
-- Sequence note: BIGSERIAL above created and owns bookings_id_seq (bigint).
-- No standalone CREATE SEQUENCE is included because the live sequence is the
-- one implied by the BIGSERIAL column definition.
-- ---------------------------------------------------------------------------
