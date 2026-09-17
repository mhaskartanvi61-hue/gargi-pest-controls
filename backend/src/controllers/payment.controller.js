/**
 * V3-P3 payment controller.
 *
 *   POST /api/payments/orders            — create/reuse a TEST payment order
 *   POST /api/payments/verify            — server-side payment verification
 *   POST /api/payments/webhook/razorpay  — provider webhook (raw body + HMAC)
 *
 * Every handler returns safe JSON only: no secrets, SQL, stacks or paths.
 */

const { ZodError } = require("zod");
const {
    createOrderSchema,
    verifyPaymentSchema,
    createQuotationOrderSchema,
    verifyQuotationPaymentSchema,
} = require("../schemas/payment.schema");

function createPaymentController(paymentService) {
    function validationError(res, err, message) {
        return res.status(400).json({
            success: false,
            error: {
                code: "VALIDATION_ERROR",
                message,
                details: err.issues.map((i) => ({
                    field: i.path.join(".") || "form",
                    message: i.message,
                })),
            },
        });
    }

    async function createOrderHandler(req, res, next) {
        try {
            const { bookingId } = createOrderSchema.parse(req.body);
            const order = await paymentService.createOrderForBooking(bookingId);
            return res.status(201).json({
                success: true,
                message: "Payment order created",
                order,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid payment request");
            return next(err);
        }
    }

    async function verifyPaymentHandler(req, res, next) {
        try {
            const input = verifyPaymentSchema.parse(req.body);
            const payment = await paymentService.verifyPayment(input);
            return res.status(200).json({
                success: true,
                message: "Payment verified",
                payment,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid payment verification data");
            return next(err);
        }
    }

    /**
     * V4-P6: create/reuse a quotation-linked TEST order. The body carries
     * ONLY the pay token; the order amount comes from the quotation row.
     * Unknown/malformed tokens → 404 (identical), payable-state violations
     * → 409/410 — all mapped to safe JSON, no internals.
     */
    async function createQuotationOrderHandler(req, res, next) {
        try {
            const { payToken } = createQuotationOrderSchema.parse(req.body);
            const order = await paymentService.createOrderForQuotation(payToken);
            return res.status(201).json({
                success: true,
                message: "Payment order created",
                order,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid payment request");
            return next(err);
        }
    }

    /**
     * V4-P6: server-side verification for a quotation-linked payment.
     * Same safe error mapping as the booking verify handler.
     */
    async function verifyQuotationPaymentHandler(req, res, next) {
        try {
            const input = verifyQuotationPaymentSchema.parse(req.body);
            const payment = await paymentService.verifyQuotationPayment(input);
            return res.status(200).json({
                success: true,
                message: "Payment verified",
                payment,
            });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid payment verification data");
            return next(err);
        }
    }

    async function webhookHandler(req, res, next) {
        try {
            const rawBody = req.body && Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
            const signature = req.get("x-razorpay-signature") || "";

            let event = null;
            try {
                event = JSON.parse(rawBody);
            } catch (err) {
                const e = new Error("Malformed webhook payload");
                e.statusCode = 400;
                e.code = "INVALID_WEBHOOK_PAYLOAD";
                return next(e);
            }

            const result = await paymentService.handleWebhook({ rawBody, signature, event });
            return res.status(200).json({ success: true, ...result });
        } catch (err) {
            return next(err);
        }
    }

    return {
        createOrderHandler,
        createQuotationOrderHandler,
        verifyPaymentHandler,
        verifyQuotationPaymentHandler,
        webhookHandler,
    };
}

module.exports = { createPaymentController };