/* Gargi Pest Controls — frontend configuration.
   Change API_BASE_URL here (or set window.GPC_API_BASE_URL before this
   script loads) when deploying the backend to a different host. */
(function () {
    "use strict";
    window.GPC_API_BASE_URL = window.GPC_API_BASE_URL || "http://localhost:5000";

    /* V4-P2 quotation print header — CONFIGURATION PLACEHOLDERS.
       None of these values are invented: fill them in when the real business
       details are finalized. Left empty, the quotation print view simply
       OMITS those fields (no placeholders, nothing invented). */
    window.GPC_QUOTATION_BUSINESS = {
        name: "Gargi Pest Controls",
        tagline: "Professional Pest Management Services",
        address: "",          // real business address — NOT yet finalized
        phone: "",            // real business phone — NOT yet finalized
        email: "",            // real business email — NOT yet finalized
        website: "",          // real website — NOT yet finalized
        registration: "",     // GST/registration if applicable — NOT yet finalized
        paymentTerms: "",     // e.g. "50% advance, balance on service" — NOT yet finalized
    };
})();
