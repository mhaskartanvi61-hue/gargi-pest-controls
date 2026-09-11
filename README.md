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

## Roadmap

- **V3-P2** — Admin Dashboard (frontend UI for the protected admin APIs)
- **V3-P3** — Notifications + Payments
- **V3-P4** — Production Hardening
