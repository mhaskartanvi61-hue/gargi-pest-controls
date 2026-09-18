/**
 * Phase G1 — booking → workflow classification (server-side authority).
 *
 * A booking either follows the DIRECT service workflow or requires a
 * QUOTATION first. The rule is derived ONLY from the stored booking mode
 * (Migration 016) — never from frontend state — so the admin UI can only
 * reflect the decision, never make it:
 *
 *   residential (Home / Bungalow — 1RK / 1BHK / 2BHK / 3BHK / Bungalow / other)
 *       → direct service workflow (no quotation step)
 *   commercial  (Building / Society / School / Company / other organization)
 *       → quotation workflow
 *
 * Pure functions, no database access, so the SAME rule is reused by the admin
 * API, dashboards and tests without duplication.
 */

/** Booking modes that must go through a quotation first. */
const QUOTATION_REQUIRED_MODES = ["commercial"];

/** Booking modes that use the direct service workflow. */
const DIRECT_MODES = ["residential"];

/**
 * Legacy/mode-less bookings are residential by definition (Migration 016
 * defaults booking_mode to 'residential'), so an absent/unknown mode is
 * treated as direct rather than forcing a spurious quotation.
 */
function normalizedMode(booking) {
    const raw = booking && booking.booking_mode;
    return raw ? String(raw) : "residential";
}

/** True when the booking must go through the quotation workflow. */
function requiresQuotation(booking) {
    return QUOTATION_REQUIRED_MODES.indexOf(normalizedMode(booking)) !== -1;
}

/** "quotation" | "direct" — a stable, client-safe discriminator. */
function workflowFor(booking) {
    return requiresQuotation(booking) ? "quotation" : "direct";
}

module.exports = {
    QUOTATION_REQUIRED_MODES,
    DIRECT_MODES,
    requiresQuotation,
    workflowFor,
};
