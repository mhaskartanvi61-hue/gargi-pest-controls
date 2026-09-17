/**
 * V4-P6 Phase 7 — invoice-generation failure visibility on payments.
 *
 * When a VERIFIED payment succeeds but invoice generation fails, the
 * financial state must remain:
 *
 *     PAYMENT = PAID
 *     INVOICE = generation error (retryable)
 *
 * A paid payment is NEVER reversed and NEVER marked failed because invoice
 * generation failed. Instead, the failure reason is recorded on the payment
 * row (`payments.invoice_error`, Migration 015) so it is admin-visible, and
 * cleared automatically on the next successful attempt (duplicate webhook,
 * duplicate verification or the explicit admin retry path).
 *
 * This module is deliberately tiny and injectable: it needs only a query
 * function, so unit tests can exercise the failure path without a database.
 */

/**
 * Set or clear the invoice failure marker on a payment row.
 *
 * @param {(sql: string, params?: unknown[]) => Promise<any>} query
 * @param {number} paymentId
 * @param {string|null} message  null/empty clears the marker (success).
 * @returns {Promise<void>}
 */
async function setInvoiceError(query, paymentId, message) {
    const clean =
        message === null || message === undefined
            ? null
            : String(message).slice(0, 500); // bounded — DB TEXT, no unbounded client data
    await query(
        `UPDATE payments
         SET invoice_error = $2, updated_at = now()
         WHERE id = $1`,
        [paymentId, clean]
    );
}

module.exports = { setInvoiceError };
