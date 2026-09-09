# Gargi Pest Controls — Website V2

A lightweight, dependency-free static website for Gargi Pest Controls, built with HTML5, CSS3 and vanilla JavaScript. V2 builds on the approved V1 design with a service-area system, an address-first booking form, detailed service sections, an accessible FAQ and a payment placeholder.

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

## Tests

The project ships with two dependency-free test suites (run the server first for browser tests):

```bash
node tests/server.js &
node tests/static.test.js   # files, HTML structure, palette, SEO, JS/CSS syntax
node tests/browser.test.js  # headless Chrome: responsive, mobile nav, form validation, console errors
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

## Enquiry / Booking Form (V2)

The booking form collects customer details, **complete service address** (address, area, city, pincode), preferred date/time and pest problem details. It validates all fields in the browser (6-digit pincode, no past dates). On submit it shows a local confirmation only — **no data is sent to any server** and no booking is confirmed. To connect a backend later, replace the `submitEnquiry()` function in `js/script.js` with a real request; everything else stays unchanged.

## Service Areas (V2)

Primary regions: **Mumbai, Thane, Navi Mumbai, Palghar**. Locality lists under each region are editable placeholders (`[ADD AREA — …]`). The site communicates: *service availability depends on the customer's exact address.*

## Payment (V2 — placeholder only)

A "Payment Options" block (Online Payment, UPI, other methods to be finalized) is marked as future functionality. No gateway, keys or processing exist.

## Roadmap

- **V3** — backend, database, online enquiry handling, online payments
- **V4** — admin dashboard, analytics, authentication
