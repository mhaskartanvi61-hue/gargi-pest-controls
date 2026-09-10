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
│   ├── routes/              # /api/health, /api/bookings
│   ├── controllers/         # request handling (service injected for tests)
│   ├── schemas/             # Zod booking validation
│   ├── services/            # booking persistence, email (structure only)
│   ├── db/                  # pg pool + schema.sql (applied manually)
│   └── middleware/          # centralized JSON error handling
├── tests/                   # Vitest + Supertest (no real DB needed)
└── .env.example             # template — never commit backend/.env
```

### Running the backend

```bash
cd backend
cp .env.example .env       # fill in DATABASE_URL when PostgreSQL is ready
npm run dev                # nodemon, or: npm start
```

- `GET  http://localhost:5000/api/health` — service + database status
- `POST http://localhost:5000/api/bookings` — create a booking enquiry (returns `status: "pending"`, never auto-confirms)

The API starts without a database (health reports `"database": "not configured"`); booking persistence requires `DATABASE_URL`.

### Database setup (one-time, manual)

PostgreSQL is **not** installed automatically. When available:

```bash
psql "$DATABASE_URL" -f backend/src/db/schema.sql
```

`schema.sql` creates the `bookings` table (idempotent, uses `IF NOT EXISTS`, never drops anything).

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

Backend tests (Vitest + Supertest, booking service mocked — no PostgreSQL required):

```bash
cd backend && npm test
```

## Brand Palette (fixed)

| Token       | Hex       | Usage |
| ----------- | --------- | ----- |
| `--primary` | `#176B3A` | Primary CTAs, headings, links, icons, active nav |
| `--dark`    | `#17221C` | Body text, footer, dark sections, nav text |
| `--accent`  | `#A8D64E` | Accent only — secondary CTA, badges, highlights |
| `--light`   | `#F7F9F5` | Page backgrounds, alternating sections, forms |
| `--white`   | `#FFFFFF` | Cards, form fields, text on dark backgrounds |

Accent `#A8D64E` is an accent color — never a dominant background.

## Placeholders to Replace Before Going Live

All editable placeholders are marked with square brackets in the HTML:

- `[ADD PHONE NUMBER]`
- `[ADD WHATSAPP NUMBER]`
- `[ADD EMAIL]`
- `[ADD BUSINESS ADDRESS]`
- `[ADD SERVICE AREA]`
- Service-area localities: `[ADD AREA — <REGION> n]`, `[TO BE FINALIZED]`
- About page paragraphs marked `[EDITABLE PLACEHOLDER: …]`
- `sitemap.xml` + `robots.txt` — replace `https://www.example.com/` with the real domain
- Logo — the current shield SVG is a placeholder treatment, not official artwork

## Enquiry / Booking Form (V3 — connected)

The booking form collects customer details, **complete service address** (address, area, city, pincode), preferred date/time and pest problem details. Client-side validation runs first; on submit it `POST`s to `API_BASE_URL + /api/bookings` (see `js/config.js`).

The UI is honest in every outcome:
- **Success** — "Booking enquiry received", reference #, status shown as **pending** (never "confirmed")
- **Validation errors** — server field errors are mapped onto the form fields
- **Server error / network failure** — a visible error states the enquiry was **NOT sent**; no success is claimed

## Service Areas (V2)

Primary regions: **Mumbai, Thane, Navi Mumbai, Palghar**. Locality lists under each region are editable placeholders (`[ADD AREA — …]`). The site communicates: *service availability depends on the customer's exact address.*

## Email / Payments / WhatsApp

- **Email** — Nodemailer module structure exists (`backend/src/services/email.service.js`) but is disabled and unconfigured; no credentials are stored.
- **Payments** — placeholder only (Online Payment, UPI, other — to be finalized). No gateway, keys or processing.
- **WhatsApp** — placeholders only; no integration yet.

## Roadmap

- **V3.x** — real database provisioning, email notifications, admin APIs (auth-protected)
- **V4** — admin dashboard, analytics, advanced business management
