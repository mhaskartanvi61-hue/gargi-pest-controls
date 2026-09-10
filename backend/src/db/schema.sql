-- Gargi Pest Controls — initial booking/enquiry table (V3.1)
-- Apply manually: psql "$DATABASE_URL" -f backend/src/db/schema.sql
-- This file is never executed automatically by the application.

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
