const { query } = require("../db/database");
const { sendBookingReceivedEmail } = require("./email.service");

const INSERT_SQL = `
    INSERT INTO bookings
        (name, phone, email, service, address, locality, city, pincode,
         preferred_date, preferred_time, message)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING id, created_at
`;

async function createBooking(data) {
    const result = await query(
        INSERT_SQL,
        [
            data.name,
            data.phone,
            data.email,
            data.service,
            data.address,
            data.locality,
            data.city,
            data.pincode,
            data.preferredDate,
            data.preferredTime,
            data.message,
        ]
    );

    const row = result.rows[0];

    // Fire-and-forget; email is not configured in V3 and must never block or
    // fail the enquiry because of mail problems.
    sendBookingReceivedEmail({ id: row.id, ...data }).catch(() => {});

    return {
        id: row.id,
        createdAt: row.created_at,
        status: "pending",
    };
}

module.exports = { createBooking };
