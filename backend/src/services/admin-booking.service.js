/**
 * V3-P1 admin booking service — read/update operations for authenticated
 * administrators only. All SQL is parameterized; callers can never influence
 * which columns are read or updated.
 *
 * Factory keeps the query injectable for tests (same pattern as the other
 * services).
 */

function createAdminBookingService({ query } = {}) {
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
        return result.rows[0] || null;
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
        return result.rows[0] || null;
    }

    return { listBookings, getBookingById, updateBookingStatus };
}

module.exports = { createAdminBookingService };
