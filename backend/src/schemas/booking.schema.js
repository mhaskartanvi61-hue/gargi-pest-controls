const { z } = require("zod");

const SERVICES = [
    "general",
    "cockroach",
    "termite",
    "rodent",
    "mosquito",
    "ant",
    "bedbug",
    "commercial",
    "other",
];

const TIME_SLOTS = ["morning", "midday", "afternoon", "evening", "flexible"];

// M8: served cities only. Palghar has been removed; no other city is accepted
// unless explicitly approved later. Locality stays free-form and separate.
const SERVICE_AREA_CITIES = ["Mumbai", "Thane", "Navi Mumbai"];

const nameSchema = z
    .string({ message: "Please enter your full name." })
    .trim()
    .min(2, "Please enter your full name.")
    .max(80, "Name is too long.")
    .regex(/^[\p{L}\p{M}'.\-\s]+$/u, "Name contains unsupported characters.");

const phoneSchema = z
    .string({ message: "Please enter a phone number." })
    .trim()
    // Indian numbers: 10 digits starting 6-9, optionally +91 / 0 prefix and
    // spaces/hyphens. Deliberately permissive so legitimate numbers pass.
    .regex(
        /^(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}$/,
        "Please enter a valid Indian phone number."
    )
    .transform((v) => v.replace(/[\s-]/g, ""))
    .refine((v) => /^(?:\+91|0)?[6-9]\d{9}$/.test(v), {
        message: "Please enter a valid Indian phone number.",
    });

const emailSchema = z
    .string({ message: "Please enter an email address." })
    .trim()
    .toLowerCase()
    .max(120, "Email is too long.")
    .pipe(z.email("Please enter a valid email address."));

const serviceSchema = z.enum(SERVICES, {
    message: "Please select a valid service.",
});

const addressSchema = z
    .string({ message: "Please enter the full service address." })
    .trim()
    .min(10, "Please enter the complete service address (at least 10 characters).")
    .max(200, "Address is too long.");

const localitySchema = z
    .string({ message: "Please enter your area or locality." })
    .trim()
    .min(2, "Please enter your area or locality.")
    .max(80, "Locality is too long.");

const citySchema = z
    .string({ message: "Please enter your city." })
    .trim()
    .min(2, "Please enter your city.")
    .max(80, "City is too long.")
    .refine(
        (v) => SERVICE_AREA_CITIES.some((c) => c.toLowerCase() === v.toLowerCase()),
        "We do not currently serve your area. Please contact us to check availability."
    );

const pincodeSchema = z
    .string({ message: "Please enter a pincode." })
    .trim()
    .regex(/^\d{6}$/, "Please enter a valid 6-digit pincode.");

const preferredDateSchema = z
    .string({ message: "Please choose a preferred date." })
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Please provide the date in YYYY-MM-DD format.")
    .refine(
        (v) => !Number.isNaN(new Date(`${v}T00:00:00`).getTime()),
        "Please provide a valid date."
    )
    .refine(
        (v) => {
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            return new Date(`${v}T00:00:00`) >= today;
        },
        "Preferred date cannot be in the past."
    );

const preferredTimeSchema = z.enum(TIME_SLOTS, {
    message: "Please choose a valid time slot.",
});

// V4-PB: two booking modes. The enum values are the storage values used by
// Migration 016 (bookings.booking_mode CHECK) — display labels live in the
// frontend and admin UI only.
const BOOKING_MODES = ["residential", "commercial"];

const bookingModeSchema = z
    .enum(BOOKING_MODES, {
        message: "Please select the property type (Home/Bungalow or Building/Society/School/Company).",
    })
    .default("residential");

const ORG_TYPES = ["building", "society", "school", "company", "other"];

// Phase B+: optional residential property type (Home / Bungalow bookings).
// Commercial premises type is modelled separately by ORG_TYPES above.
const PROPERTY_TYPES = ["1rk", "1bhk", "2bhk", "3bhk", "bungalow", "other"];

const propertyTypeSchema = z.preprocess(
    (v) => (v === "" ? null : v),
    z
        .enum(PROPERTY_TYPES, {
            message: "Please select a valid property type.",
        })
        .nullish()
);

// Phase B+: approximate number of premises / units / areas for commercial
// bookings. Optional; bounded as a sanity guard (DB CHECK mirrors 1..10000).
const unitsCountSchema = z.preprocess(
    (v) => (v === "" ? null : v),
    z.coerce
        .number({ message: "Please enter a valid number of premises/units." })
        .int("Please enter a whole number of premises/units.")
        .min(1, "Number of premises/units must be at least 1.")
        .max(10000, "Number of premises/units is too large.")
        .nullish()
);

const orgTypeSchema = z
    .enum(ORG_TYPES, {
        message: "Please select the type of premises.",
    })
    .nullish();

const orgNameSchema = z
    .string({ message: "Please enter the organization / building / society name." })
    .trim()
    .min(2, "Please enter the organization / building / society name.")
    .max(120, "Organization name is too long.")
    .nullish();

const orgContactNameSchema = z
    .string({ message: "Please enter the contact person's name." })
    .trim()
    .min(2, "Please enter the contact person's name.")
    .max(80, "Contact person name is too long.")
    .regex(/[\p{L}]/u, "Please enter the contact person's name.")
    .nullish();

const messageSchema = z
    .string({ message: "Please describe the pest problem." })
    .trim()
    .min(10, "Please provide a few details (at least 10 characters).")
    .max(1000, "Message is too long.");

const bookingCreateSchema = z
    .object({
        name: nameSchema,
        phone: phoneSchema,
        email: emailSchema,
        service: serviceSchema,
        address: addressSchema,
        locality: localitySchema,
        city: citySchema,
        pincode: pincodeSchema,
        preferredDate: preferredDateSchema,
        preferredTime: preferredTimeSchema,
        message: messageSchema,
        // V4-PB: mode + organization fields. mode defaults to 'residential'
        // so older clients (and the existing V3 form) keep working unchanged.
        mode: bookingModeSchema,
        orgType: orgTypeSchema,
        orgName: orgNameSchema,
        orgContactName: orgContactNameSchema,
        // Phase B+: optional property detail (mode-specific).
        propertyType: propertyTypeSchema,
        unitsCount: unitsCountSchema,
    })
    // V4-PB conditional rules: only COMMERCIAL bookings may carry (and must
    // carry) organization details. Residential bookings must not send them,
    // so a stray value can never silently masquerade as property data.
    .superRefine((data, ctx) => {
        if (data.mode !== "commercial") {
            for (const field of ["orgType", "orgName", "orgContactName"]) {
                if (data[field] !== null && data[field] !== undefined && data[field] !== "") {
                    ctx.addIssue({
                        code: "custom",
                        path: [field],
                        message: "Organization details apply only to Building/Society/School/Company bookings.",
                    });
                }
            }
            // Number of premises/units is meaningful only for commercial
            // properties — a residential booking must not carry it.
            if (data.unitsCount !== null && data.unitsCount !== undefined) {
                ctx.addIssue({
                    code: "custom",
                    path: ["unitsCount"],
                    message: "Number of premises/units applies only to Building/Society/School/Company bookings.",
                });
            }
            return;
        }
        // Commercial premises type comes from orgType — a residential
        // property type must not be attached to a commercial booking.
        if (data.propertyType !== null && data.propertyType !== undefined) {
            ctx.addIssue({
                code: "custom",
                path: ["propertyType"],
                message: "Residential property type applies only to Home/Bungalow bookings.",
            });
        }
        if (!data.orgName) {
            ctx.addIssue({
                code: "custom",
                path: ["orgName"],
                message: "Please enter the organization / building / society name.",
            });
        }
        if (!data.orgType) {
            ctx.addIssue({
                code: "custom",
                path: ["orgType"],
                message: "Please select the type of premises.",
            });
        }
        // The contact person is optional for organizations — the submitter
        // (name above) remains the primary contact when it is omitted.
    });

module.exports = {
    bookingCreateSchema,
    SERVICES,
    TIME_SLOTS,
    SERVICE_AREA_CITIES,
    BOOKING_MODES,
    ORG_TYPES,
    PROPERTY_TYPES,
};
