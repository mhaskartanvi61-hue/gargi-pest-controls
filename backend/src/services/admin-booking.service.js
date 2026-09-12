/**
 * V3-P1 admin booking service — read/update operations for authenticated
 * administrators only. All SQL is parameterized; callers can never influence
 * which columns are read or updated.
 *
 * V3-P3: successful status changes enqueue a booking-status notification
 * (fire-and-forget — a notification failure never affects the update).
 *
 * Factory keeps the query injectable for tests (same pattern as the other
 * services).
 */

const { enqueueNotification: defaultEnqueueNotification } = require("./notification.service");

const STATUS_NOTIFICATION_TYPE = {
    confirmed: "BOOKING_CONFIRMED",
    completed: "BOOKING_COMPLETED",
    cancelled: "BOOKING_CANCELLED",
};

function createAdminBookingService({ query, notifications = defaultEnqueueNotification } = {}) {
    /**
     * List bookings, newest first, with safe pagination + optional status
     * filter. Column list is fixed in code — never client-controlled.
     */
    async function listBookings({ status, limit = 20, offset = 0 } = {}) {
        const params = [];
        const where = status ? "WHERE b.status = $1" : "";
        if (status) params.push(status);
        params.push(limit, offset);

        const sql = `
            SELECT b.id, b.name, b.phone, b.email, b.service, b.address,
                   b.locality, b.city, b.pincode, b.preferred_date,
                   b.preferred_time, b.message, b.status, b.created_at,
                   b.updated_at
            FROM bookings b
            ${where}
            ORDER BY b.created_at DESC, b.id DESC
            LIMIT $${params.length - 1} OFFSET $${params.length}
        `;
        const result = await query(sql, params);
        const countSql = `SELECT count(*)::int AS total FROM bookings b ${where}`;
        const countResult = await query(
            countSql,
            status ? [status] : []
        );

        return {
            bookings: result.rows,
            total: countResult.rows[0].total,
            limit,
            offset,
        };
    }

    async function getBookingById(id) {
        const result = await query(
            `
            SELECT b.id, b.name, b.phone, b.email, b.service, b.address,
                   b.locality, b.city, b.pincode, b.preferred_date,
                   b.preferred_time, b.message, b.status, b.created_at,
                   b.updated_at
            FROM bookings b
            WHERE b.id = $1
            `,
            [id]
        );
        const booking = result.rows[0] || null;

        // V3-P3: attach the latest payment for admin visibility (protected
        // endpoint only). Never exposes provider credentials — only the
        // payment status + non-secret identifiers.
        if (booking) {
            const payResult = await query(
                `
                SELECT id, provider, provider_order_id, provider_payment_id,
                       amount_paise, currency, status, created_at, updated_at,
                       paid_at
                FROM payments
                WHERE booking_id = $1
                ORDER BY created_at DESC, id DESC
                LIMIT 1
                `,
                [id]
            );
            booking.payment = payResult.rows[0] || null;
        }
        return booking;
    }

    /**
     * Update ONLY bookings.status (+ updated_at). The status value has passed
     * Zod enum validation; id is validated server-side. No other column can
     * ever be modified through this path.
     */
    async function updateBookingStatus(id, status) {
        const result = await query(
            `
            UPDATE bookings
            SET status = $2, updated_at = now()
            WHERE id = $1
            RETURNING id, status, created_at, updated_at
            `,
            [id, status]
        );
        const row = result.rows[0] || null;

        // V3-P3: enqueue a status notification for real updates only.
        // Fire-and-forget; must never fail the admin request.
        if (row) {
            const type = STATUS_NOTIFICATION_TYPE[status];
            if (type) {
                try {
                    const emailResult = await query(
                        "SELECT email FROM bookings WHERE id = $1",
                        [id]
                    );
                    const email = (emailResult.rows[0] && emailResult.rows[0].email) || "";
                    notifications({ bookingId: id, type, recipient: email });
                } catch (err) {
                    // Notification lookup failure must not roll back the status
                    // update — the update is already committed.
                    console.error(`[notification] enqueue failed for booking ${id}: ${err.message}`);
                }
            }
        }
        return row;
    }

    return { listBookings, getBookingById, updateBookingStatus };
}

module.exports = { createAdminBookingService };
