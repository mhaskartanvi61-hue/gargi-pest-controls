/* ==========================================================================
   Gargi Pest Controls — Frontend Configuration (placeholders)
   ========================================================================== */

/* ---------- Phone / WhatsApp numbers ----------
   Replace the placeholder values below with the actual mobile numbers
   before going live.  These are the only places you need to edit.
========================================================================== */

 /* Calling number used by all tel: links.
    Format: +919833211985  (10-digit Indian number without leading zero)
    Example (to replace): +919833211985 */
window.GPC_CONFIG = window.GPC_CONFIG || {};

window.GPC_CONFIG.callingNumber = '+919833211985';
window.GPC_CONFIG.callNumber = window.GPC_CONFIG.callingNumber;
window.GPC_CONFIG.phoneNumber = window.GPC_CONFIG.callingNumber;
window.GPC_CONFIG.CALL_NUMBER = window.GPC_CONFIG.callingNumber;
window.GPC_CONFIG.PHONE_NUMBER = window.GPC_CONFIG.callingNumber;

/* WhatsApp number used by all wa.me links.
    Format: 919833211985  (digits only, without + or spaces)
    The pre-filled message is appended automatically.
    Example (to replace): 9833211985 */
window.GPC_CONFIG.whatsappNumber = '919833211985';
window.GPC_CONFIG.whatsAppNumber = window.GPC_CONFIG.whatsappNumber;
window.GPC_CONFIG.WHATSAPP_NUMBER = window.GPC_CONFIG.whatsappNumber;

/* Pre-filled WhatsApp message (keep as‑is; do not URL‑encode the
   user‑visible part — the library will encode it). */
window.GPC_CONFIG.whatsappMessage =
  'Hello%2C%20I%20need%20pest%20control%20services.%20Please%20share%20the%20details.';
