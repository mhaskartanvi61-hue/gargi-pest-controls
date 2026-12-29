# Gargi Pest Controls — Website

A simple, static website for Gargi Pest Controls. Customers browse services and contact the business through phone calls and WhatsApp.

## Project Structure

```
gargi-pest-controls/
├── index.html          # Home
├── services.html       # Services
├── about.html          # About Us
├── contact.html        # Contact Us (phone + WhatsApp)
├── robots.txt
├── sitemap.xml
├── README.md
├── css/
│   └── style.css       # All styles, brand CSS variables in :root
├── js/
│   ├── config.js       # Centralized phone/WhatsApp configuration
│   └── script.js       # Mobile nav, footer year, phone link init
└── images/
    ├── logo/           # Official business logo
    ├── hero/
    └── services/
```

## Running Locally

No build step and no dependencies. Open `index.html` directly in a browser, or serve the folder with the bundled zero-dependency server:

```bash
node tests/server.js        # serves http://localhost:8137
```

## Phone Configuration

All phone and WhatsApp numbers are centralized in `js/config.js`:

- Calling: `+919833211985`
- WhatsApp: `919833211985`
- WhatsApp message: `Hello, I need pest control services. Please share the details.`

The `initPhoneLinks()` function in `js/script.js` drives all `tel:` and `wa.me` links at runtime.

## Tests

- `tests/static.test.js` — static file and markup checks (Node.js, no dependencies).
- `tests/browser.test.js` — headless Chrome browser tests (requires Chrome installed).

Run static tests:
```bash
node tests/static.test.js
```

Run browser tests (requires Chrome):
```bash
node tests/browser.test.js
```

## Architecture

This is a purely static website. There is no backend, database, authentication, booking system, or payment processing. Customers contact the business exclusively through phone calls and WhatsApp.
