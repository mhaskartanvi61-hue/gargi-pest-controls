# Gargi Pest Controls — Website V3

Dependency-free V2 frontend (HTML5, CSS3, vanilla JavaScript) plus the **V3 backend foundation**: a Node.js/Express API with Zod validation and a PostgreSQL persistence layer for booking enquiries.

## Project Structure

```
gargi-pest-controls/
├── index.html          # Home
├── services.html       # Services
├── about.html          # About Us
├── contact.html        # Contact Us + enquiry form
├── robots.txt
├── sitemap.xml
├── README.md
├── css/
│   └── style.css       # All styles, brand CSS variables in :root
├── js/
│   └── script.js       # Mobile nav, footer year, enquiry form validation
└── images/
    ├── logo/           # Replace text/SVG logo with official artwork here
    ├── hero/
    └── services/
```

## Running Locally

No build step and no dependencies. Open `index.html` directly in a browser, or serve the folder with the bundled zero-dependency server:

```bash
node tests/server.js        # serves http://localhost:8137
```

## Backend (V3)

```
backend/
├── src/
│   ├── server.js            # HTTP entrypoint (graceful shutdown)
│   ├── app.js               # Express app: helmet, CORS allowlist, routes
│   ├── config/env.js        # environment configuration (dotenv)
│   ├── routes/              # /api/health, /api/bookings, /api/auth, /api/admin
│   ├── controllers/         # request handling (services injected for tests)
│   ├── schemas/             # Zod booking/admin validation
│   ├── services/            # bookings, admin auth, email (structure only)
│   ├── db/                  # pg pool + schema.sql + migrations (applied manually)
│   └── middleware/          # JSON errors, JWT auth, login rate limiting
├── scripts/create-admin.js  # admin provisioning (password via env var only)
├── tests/                   # Vitest + Supertest (real-DB E2E gated on DATABASE_URL)
└── .env.example             # template — never commit backend/.env
```

### Running the backend

```bash
cd backend
cp .env.example .env       # fill in DATABASE_URL when PostgreSQL is ready
npm run dev                # nodemon, or: npm start
```

- `GET   http://localhost:5000/api/health` — service + database status
- `POST  http://localhost:5000/api/bookings` — create a booking enquiry (returns `status: "pending"`, never auto-confirms)
- `POST  http://localhost:5000/api/auth/login` — admin login (rate-limited; returns a Bearer JWT)
- `GET   http://localhost:5000/api/admin/bookings` — protected: paginated bookings, newest first, optional `?status=`
- `GET   http://localhost:5000/api/admin/bookings/:id` — protected: single booking
- `PATCH http://localhost:5000/api/admin/bookings/:id/status` — protected: update status only

There are **no public booking-read endpoints** — customers cannot enumerate bookings; reads are admin-only.

The API starts without a database (health reports `"database": "not configured"`); booking persistence requires `DATABASE_URL`.

### Database setup (one-time, manual)

PostgreSQL is **not** installed automatically. When available:

```bash
psql "$DATABASE_URL" -f backend/src/db/schema.sql
psql "$DATABASE_URL" -f backend/src/db/migrations/007_create_admins.sql   # V3-P1 admins table (idempotent)
```

`schema.sql` creates the `bookings` table (idempotent, uses `IF NOT EXISTS`, never drops anything). Migration 007 adds the `admins` table — also idempotent; `password_hash` is DB-enforced to the `scrypt$<salt>$<key>` format, so plaintext passwords are structurally impossible.

### Admin account provisioning (V3-P1)

```bash
ADMIN_PASSWORD='…min 12 chars…' node backend/scripts/create-admin.js <username>
```

The password is read from the `ADMIN_PASSWORD` environment variable only — it is never a CLI argument, never logged, never committed. Only the scrypt hash is stored.

### Admin authentication (V3-P1)

- `POST /api/auth/login` validates `{ username, password }` with Zod, authenticates against the `admins` table (scrypt + constant-time compare, uniform 401 for unknown user / wrong password), and returns a 8-hour **HS256 JWT** (`Authorization: Bearer …`). Payload contains only `sub`, `username`, `role`.
- `JWT_SECRET` must be set in the environment (≥ 32 chars). Generate: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
- Login abuse protection: 10 failed attempts / 10 min / IP+username → HTTP 429 (in-memory, dependency-free).
- All `/api/admin/*` routes require the Bearer token; missing/invalid/expired → 401.

### API error format

```json
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "Invalid booking data", "details": [ { "field": "pincode", "message": "Please enter a valid 6-digit pincode." } ] } }
```

Production responses never include stack traces, paths or credentials. CORS origins are allowlisted via `CORS_ORIGIN` (no `*`).

## Tests

Frontend suites are dependency-free (run the static server first for browser tests):

```bash
node tests/server.js &
node tests/static.test.js   # files, HTML structure, palette, SEO, JS/CSS syntax, V3 contract
node tests/browser.test.js  # headless Chrome: responsive, nav, form + API stubs, FAQ, console errors
```

Backend tests (Vitest + Supertest — services mocked by default; the real-PostgreSQL E2E suite runs automatically when `DATABASE_URL` is configured and skips otherwise):

```bash
cd backend && npm test
```

E2E admin-auth tests additionally require `E2E_ADMIN_USERNAME` / `E2E_ADMIN_PASSWORD` in `backend/.env` (local only, never committed) matching a provisioned admin account.

## Brand Palette (fixed)

| Token       | Hex       | Usage |
| ----------- | --------- | ----- |
| `--primary` | `#176B3A` | Primary CTAs, headings, links, icons, active nav |
| `--dark`    | `#17221C` | Body text, footer, dark sections, nav text |
| `--accent`  | `#A8D64E` | Accent only — secondary CTA, badges, highlights |
| `--light`   | `#F7F9F5` | Page backgrounds, alternating sections, forms |
| `--white`   | `#FFFFFF` | Cards, form fields, text on dark backgrounds |

Accent `#A8D64E` is an accent color — never a dominant background.

## Deployment configuration still required

No real contact details or production domain are published in this repository. Nothing below is invented — it must be supplied at deployment time by the business owner.

**Public contact details (currently shown on the site as "contact details coming soon"):**

- Phone and WhatsApp numbers
- Email address
- Business address
- Exact locality lists per city (Mumbai, Thane, Navi Mumbai)

**Site configuration:**

- `sitemap.xml` and `robots.txt` use a neutral `{{SITE_URL}}` token — replace it with the real production domain at deploy time.
- PNG favicon fallback is optional; the SVG favicon works in all modern browsers.

**Backend environment (see `backend/.env.example`; never commit `backend/.env`):**

- `PORT`, `NODE_ENV` — standard server settings (`NODE_ENV=production` in production).
- `CORS_ORIGIN` — comma-separated allowlist of frontend origins (e.g. `https://YOUR-DOMAIN`). No `*`.
- `DATABASE_URL` — PostgreSQL connection string (booking persistence).
- `JSON_LIMIT`, `MAIL_NOTIFICATIONS_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` — as applicable.

**Frontend environment:**

- `GPC_API_BASE_URL` — set `window.GPC_API_BASE_URL` (e.g. in `js/config.js`) to the deployed API origin before `js/script.js` loads. It defaults to `http://localhost:5000` for local development only.


The local development configuration keeps working unchanged: `node tests/server.js` (frontend on port 8137) plus the backend on port 5000.

## Enquiry / Booking Form (V3 — connected)

The booking form collects customer details, **complete service address** (address, area, city, pincode), preferred date/time and pest problem details. Client-side validation runs first; on submit it `POST`s to `API_BASE_URL + /api/bookings` (see `js/config.js`).

The UI is honest in every outcome:
- **Success** — "Booking enquiry received", reference #, status shown as **pending** (never "confirmed")
- **Validation errors** — server field errors are mapped onto the form fields
- **Server error / network failure** — a visible error states the enquiry was **NOT sent**; no success is claimed

## Service Areas (V2)

Primary service areas: **Mumbai, Thane, Navi Mumbai** (Palghar is no longer served; the API accepts these three cities only). The site communicates: *service availability depends on the customer's exact address.*

## Email / Payments / WhatsApp

- **Email** — Nodemailer module structure exists (`backend/src/services/email.service.js`) but is disabled and unconfigured; no credentials are stored.
- **Payments** — planned future functionality (Online Payment, UPI, other methods TBD). No gateway, keys or processing.
- **WhatsApp** — no integration yet; a channel is planned once the number is published.

## Admin Dashboard (V3-P2)

Internal booking-management UI, separate from the public site (no links from public pages, `noindex` on both pages).

- **Admin login** — `admin/login.html` → `POST /api/auth/login`, stores the Bearer JWT in `sessionStorage` only (never passwords, never persisted to disk), then redirects to the dashboard.
- **Admin dashboard** — `admin/index.html` — booking list (20/page, newest first), status filter, pagination, refresh, summary counts (Total / Pending / Confirmed / Completed / Cancelled, all API-backed), booking details modal, and status updates via `PATCH /api/admin/bookings/:id/status`.
- **Session handling** — any 401 from a protected API clears auth and redirects to `admin/login.html?expired=1` (safe message shown). Logout clears the token and returns to login.
- **Security** — all customer content rendered with `textContent` (no `innerHTML`), no credentials/secrets in frontend source, no notification claims (email/WhatsApp do not exist yet), backend remains the authority for statuses.

### Running the admin UI locally

```bash
node tests/server.js            # serves the site + admin area on http://localhost:8137
# backend on port 5000 (see Backend section) — CORS_ORIGIN must include http://localhost:8137
```

Open `http://localhost:8137/admin/login.html` and sign in with a provisioned admin account (see Admin account provisioning).

### V3-P2 test commands

```bash
node tests/server.js &          # required for browser tests
node tests/static.test.js       # public site static checks
node tests/admin-static.test.js # admin dashboard static + security checks
node tests/browser.test.js      # public site browser tests
node tests/admin-browser.test.js# admin browser tests (API stubbed)
```

## Notifications + Payments (V3-P3)

**TEST/SANDBOX ONLY — live payments are BLOCKED until V3-P4.**

### Notifications (provider-independent)

- `notifications` table (migration 008) records every event: `BOOKING_CREATED`, `BOOKING_CONFIRMED`, `BOOKING_COMPLETED`, `BOOKING_CANCELLED`, `PAYMENT_SUCCESS`, `PAYMENT_FAILED` with status `pending → sent | failed`.
- A row is written **before** any provider attempt and updated only when the provider confirms — delivery is never claimed otherwise.
- Adapters are replaceable: `log` (default dev audit trail) and `email` (Nodemailer, enabled via `NOTIFICATION_CHANNEL=email` + SMTP config).
- Notifications never control booking/payment state and never block requests (fire-and-forget, failures are safe).

### Payments (Razorpay TEST mode)

- `payments` table (migration 009): `booking_id` FK (`ON DELETE RESTRICT`), provider order/payment IDs unique where present, amount stored server-side in paise, currency fixed to `INR`.
- **Safety gate:** every payment operation requires `RAZORPAY_MODE=test` with key credentials; anything else (including `live`) keeps payments disabled (`PAYMENT_NOT_CONFIGURED`).
- Endpoints:
  - `POST /api/payments/orders` — create/reuse a TEST order for a booking (amount from server-side `PAYMENT_AMOUNT_PAISE`; the client can never choose it)
  - `POST /api/payments/verify` — server-side verification (HMAC signature + stored amount/currency + booking relationship); the client can never mark a payment PAID
  - `POST /api/payments/webhook/razorpay` — raw-body webhook with HMAC signature verification; idempotent (duplicates and late events are no-ops, a paid payment is never downgraded)
- Admin dashboard booking details show payment status / amount / currency / provider / provider payment ID / payment date (protected endpoint only).
- Zero new dependencies: provider calls use Node built-ins (`fetch` + `crypto` HMAC).

### V3-P3 environment (see `backend/.env.example`)

```
NOTIFICATION_CHANNEL=log
RAZORPAY_MODE=test
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
PAYMENT_AMOUNT_PAISE=10000
```

Apply migrations (manual, idempotent):

```bash
psql "$DATABASE_URL" -f backend/src/db/migrations/008_create_notifications.sql
psql "$DATABASE_URL" -f backend/src/db/migrations/009_create_payments.sql
```

### V3-P3 test commands

```bash
cd backend && npm test   # includes notification/payment/webhook suites + real-DB E2E
```

## Internal Booking Workflow (V4-P1)

Server-side validated booking lifecycle across the existing stack — no new frameworks, no worker accounts, no second notification/payment system.

### Lifecycle

```
pending → confirmed → assigned → in_progress → completed
   \          \           \
 cancelled   cancelled   cancelled
```

- Transitions are validated **server-side** (`STATUS_TRANSITIONS` map in `admin-booking.service.js`); arbitrary jumps are rejected with `409 INVALID_STATUS_TRANSITION`.
- `completed` and `cancelled` are terminal — they can never return to an active state.
- The status UPDATE is guarded (`WHERE id = $1 AND status = $3`) so concurrent changes surface as a conflict instead of being overwritten.
- `in_progress` stamps `service_started_at`; `completed` stamps `service_completed_at`.

### Database (migration 010 — manual, idempotent)

- `bookings`: `status` CHECK widened to the 6-value lifecycle (existing rows preserved); new nullable columns `confirmed_date DATE`, `confirmed_time TEXT` (same 5 slots as `preferred_time`), `admin_notes TEXT`, `assigned_to TEXT`, `service_started_at TIMESTAMPTZ`, `service_completed_at TIMESTAMPTZ`; index `idx_bookings_status_confirmed`.
- `notifications`: `type` CHECK widened with `BOOKING_ASSIGNED` and `BOOKING_IN_PROGRESS` (records flow through the existing V3-P3 architecture).
- Rollback: `backend/src/db/migrations/rollback/010_booking_workflow.sql`.

```bash
psql "$DATABASE_URL" -f backend/src/db/migrations/010_booking_workflow.sql
```

### Admin API (all JWT-protected, Zod-validated, parameterized SQL)

- `GET /api/admin/bookings` — list (unchanged shape, now includes the workflow fields; supports `status` filter)
- `GET /api/admin/bookings/:id` — detail; now also includes the notification trail (safe fields only)
- `PATCH /api/admin/bookings/:id/status` — validated transition + status notification (fire-and-forget)
- `PATCH /api/admin/bookings/:id` — **new**: set `confirmedDate` / `confirmedTime` / `adminNotes` / `assignedTo` (only provided fields are written; the column set is fixed server-side)

### Admin dashboard

- Summary cards now count all six statuses; status filter covers all six.
- Booking table shows status, confirmed date/time and assignment columns.
- Detail view shows the full lifecycle (`pending → confirmed → assigned → in progress → completed`) with the current step highlighted, plus confirmed date/time, internal notes, assignment and the notification trail.
- Detail view includes a schedule & notes form that PATCHes only the changed fields, and a transition-aware status selector (terminal bookings show a safe message instead of a select).
- All customer-controlled content remains rendered via `textContent` (XSS-safe).

### Notifications (unchanged architecture)

- `assigned → BOOKING_ASSIGNED`, `in_progress → BOOKING_IN_PROGRESS` enqueue through the existing provider abstraction (log/email).
- Notification failure never breaks a booking status update.

### V4-P1 test commands

```bash
cd backend && npm test               # 165 tests incl. real-DB E2E
node tests/static.test.js            # public site + backend shape checks
node tests/admin-static.test.js     # admin static + security checks
node tests/server.js &               # then:
node tests/browser.test.js           # public site browser tests
node tests/admin-browser.test.js     # admin browser tests (API stubbed)
```

## Quotation Management (V4-P2)

Admin quotation system linked to the existing bookings — no new frameworks, no second notification/payment system, no live payments.

### Workflow

```
booking → draft → sent → accepted | rejected | expired | cancelled
```

- Transitions are validated **server-side** (`QUOTATION_STATUS_TRANSITIONS` in `quotation.service.js`); invalid hops return `409 INVALID_STATUS_TRANSITION`.
- `accepted`, `rejected`, `expired`, `cancelled` are terminal.
- **Accepted ≠ paid** — payments remain the separate V3-P3 system; only verified payment is paid.

### Database (migration 011 — manual, idempotent)

- `quotations`: quotation_number (UNIQUE, `GPC-Q-000001` format), booking_id FK `ON DELETE RESTRICT`, status CHECK, integer-paise amounts with a storage-level `total = subtotal − discount + tax` CHECK, `valid_until ≥ issue_date` CHECK.
- `quotation_items`: FK to quotations `ON DELETE CASCADE`, positive quantity, non-negative unit price, `line_total = quantity × unit_price` CHECK.
- `quotation_number_seq`: deterministic server-side numbering (uniqueness enforced by UNIQUE index, not timestamps).
- `notifications.type` CHECK widened with `QUOTE_SENT`, `QUOTE_ACCEPTED`, `QUOTE_REJECTED`, `QUOTE_EXPIRED` (same V3-P3 architecture).
- Rollback: `backend/src/db/migrations/rollback/011_create_quotations.sql`.

```bash
psql "$DATABASE_URL" -f backend/src/db/migrations/011_create_quotations.sql
```

### Admin API (all JWT-protected, Zod-validated, parameterized SQL)

- `POST /api/admin/quotations` — create a draft for an existing booking (transaction: quotation + items + totals atomically)
- `GET /api/admin/quotations` — paginated list, `status`/`bookingId` filters
- `GET /api/admin/quotations/:id` — detail incl. customer info read from the linked booking
- `PATCH /api/admin/quotations/:id` — draft-only financial/notes editing (row locked `FOR UPDATE`, guarded `AND status = 'draft'`)
- `PATCH /api/admin/quotations/:id/status` — controlled transitions + `QUOTE_*` notification (fire-and-forget)

### Financial calculation safety

- All money math is **server-side, integer paise** — no floats. The browser sends descriptions, quantities and unit prices; the server recalculates line totals, subtotal, discount sanity and total. Client-supplied totals are never stored.
- Quantity: positive integer. Unit price/discount: non-negative integers. Discount > subtotal → 400. Line amounts and totals must fit a DB INT and JS safe-integer range.
- **Tax is pinned to 0** — no GST rate is invented. Real tax settings must be supplied as an explicit business configuration before tax can be enabled.

### Admin UI + print

- New `admin/quotations.html` (+ `js/admin-quotations.js`): list with status filter and pagination, create-from-booking form with line-item rows (description / qty / unit price in ₹), draft editor, transition-aware status select, and booking-detail integration (linked quotations mini list).
- Print-ready quotation renders into an isolated iframe via `window.print()` (Save as PDF works through the browser's print dialog). **No PDF dependency added** — a high-quality HTML print view was chosen deliberately to keep the dependency surface zero.
- Business identity (address/phone/email/website/registration) renders from `window.GPC_QUOTATION_BUSINESS` in `js/config.js`; all values are empty placeholders marked "to be configured" — nothing invented. Internal notes are never included in the print view.

### V4-P2 test commands

```bash
cd backend && npm test               # includes quotation unit/API + real-DB E2E
node tests/admin-static.test.js     # quotation UI static + security checks
node tests/server.js &               # then:
node tests/admin-browser.test.js     # quotation browser tests (API stubbed)
```

## Booking Modes (V4-PB)

The public booking form supports two clearly separated modes:

- **Home / Bungalow** (`residential`) — the long-standing default; existing forms and API clients keep working unchanged.
- **Building / Society / School / Company** (`commercial`) — additionally collects the premises type (`building|society|school|company|other`), the organization/building/society name, and an optional contact person.

### Rules

- The mode is **server-validated** (`booking.schema.js`): commercial bookings require `orgName` + `orgType`; residential bookings must NOT send organization fields (a stray value is rejected, never silently stored).
- The selected mode is **stored reliably** (`bookings.booking_mode`, Migration 016 — NOT NULL DEFAULT 'residential' + CHECK). Old bookings are residential by definition; no backfill was needed.
- Admin dashboard rows and the booking/quotation detail views show a **Home / Bungalow** or **Building / Society / School / Company** chip plus the organization details for commercial bookings.
- Quotations continue to read customer/property data from the linked booking — no data duplication; the customer quotation view shows the organization block for commercial bookings.

```bash
psql "$DATABASE_URL" -f backend/src/db/migrations/016_booking_modes.sql
```

Rollback: `backend/src/db/migrations/rollback/016_booking_modes.sql`.

## Roadmap

- **V3-P4** — Production Hardening (including live payment configuration)
