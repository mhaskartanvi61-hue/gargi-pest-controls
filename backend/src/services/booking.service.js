const { query: defaultQuery } = require("../db/database");
const { sendBookingReceivedEmail: defaultSendEmail } = require("./email.service");
const { enqueueNotification: defaultEnqueueNotification } = require("./notification.service");

/**
 * Resolves the catalog row for a booking's service code (M7). Parameterized;
 * the code comes from API-level enum validation and the services table
 * remains the source of truth for bookings.service_id.
 */
const FIND_SERVICE_SQL = `
    SELECT id
    FROM services
    WHERE code = $1
`;

const INSERT_SQL = `
    INSERT INTO bookings
        (name, phone, email, service, service_id, address, locality, city, pincode,
         preferred_date, preferred_time, message, booking_mode, org_name,
         org_contact_name, org_type, property_type, units_count)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
    RETURNING id, created_at
`;

/**
 * Factory keeps the database query and email sender injectable so tests can
 * run without PostgreSQL (same pattern as the controller factory).
 */
function createBookingService({
    query = defaultQuery,
    sendEmail = defaultSendEmail,
    notifications = defaultEnqueueNotification,
} = {}) {
    async function createBooking(data) {
        // Resolve the FK before inserting: never store a booking with a NULL
        // service_id. Plain lookup + insert; no transaction is required.
        const service = await query(FIND_SERVICE_SQL, [data.service]);
        const serviceRow = service.rows[0];
        if (!serviceRow) {
            // Fail safely. No SQL, internals or stack reach the client — the
            // error middleware maps this to a generic 500 (INTERNAL_ERROR).
            const err = new Error(
                `Service code not found in the services catalog: ${data.service}`
            );
            throw err;
        }

        const result = await query(
            INSERT_SQL,
            [
                data.name,
                data.phone,
                data.email,
                data.service,
                serviceRow.id,
                data.address,
                data.locality,
                data.city,
                data.pincode,
                data.preferredDate,
                data.preferredTime,
                data.message,
                // V4-PB: mode defaults to 'residential' (schema-level default);
                // organization fields are present only for commercial bookings.
                data.mode || "residential",
                data.orgName || null,
                data.orgContactName || null,
                data.orgType || null,
                // Phase B+: optional mode-specific property detail (NULL when
                // absent — legacy and mode-less clients keep working).
                data.propertyType || null,
                data.unitsCount === undefined || data.unitsCount === null || data.unitsCount === ""
                    ? null
                    : data.unitsCount,
            ]
        );

        const row = result.rows[0];

        // Fire-and-forget; email is not configured in V3 and must never block or
        // fail the enquiry because of mail problems.
        sendEmail({ id: row.id, ...data }).catch(() => {});

        // V3-P3: BOOKING_CREATED notification — fire-and-forget audit event.
        // A notification failure (sync throw or async rejection) must never
        // affect the booking response.
        try {
            notifications({ bookingId: row.id, type: "BOOKING_CREATED", recipient: data.email });
        } catch (err) {
            console.error(`[notification] enqueue failed for booking ${row.id}: ${err.message}`);
        }

        return {
            id: row.id,
            createdAt: row.created_at,
            status: "pending",
        };
    }

    return { createBooking };
}

// Default instance keeps the historical export shape used by app.js.
const { createBooking } = createBookingService();

module.exports = { createBooking, createBookingService };
