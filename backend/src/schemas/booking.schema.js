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

const messageSchema = z
    .string({ message: "Please describe the pest problem." })
    .trim()
    .min(10, "Please provide a few details (at least 10 characters).")
    .max(1000, "Message is too long.");

const bookingCreateSchema = z.object({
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
});

module.exports = { bookingCreateSchema, SERVICES, TIME_SLOTS, SERVICE_AREA_CITIES };
