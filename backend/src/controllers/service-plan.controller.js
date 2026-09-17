/**
 * V4-P5 admin service-plan controller — JWT guard applied by the admin router.
 * Every handler validates its input with the strict Zod schemas and returns
 * safe JSON only. The reminder sweep is also admin-triggerable so the exact
 * same idempotent service code can later be wired to a cron/worker.
 */

const { ZodError } = require("zod");
const {
    createPlanSchema,
    completeOccurrenceSchema,
    planListQuerySchema,
    occurrenceListQuerySchema,
    positiveIdSchema,
} = require("../schemas/service-plan.schema");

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

function createServicePlanController(servicePlanService) {
    /** POST /api/admin/service-plans — create plan + generate occurrences. */
    async function createPlanHandler(req, res, next) {
        try {
            const input = createPlanSchema.parse(req.body);
            const result = await servicePlanService.createPlan(input);
            return res.status(201).json({ success: true, plan: result.plan, occurrences: result.occurrences });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid plan input");
            return next(err);
        }
    }

    /** GET /api/admin/service-plans — list (paginated, filters). */
    async function listPlansHandler(req, res, next) {
        try {
            const q = planListQuerySchema.parse(req.query);
            const { plans, total } = await servicePlanService.listPlans(q);
            return res.status(200).json({ success: true, plans, total });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid query");
            return next(err);
        }
    }

    /** GET /api/admin/service-plans/:id — detail incl. occurrences. */
    async function getPlanHandler(req, res, next) {
        try {
            const id = positiveIdSchema.parse(req.params.id);
            const plan = await servicePlanService.getPlanById(id);
            if (!plan) {
                return res.status(404).json({
                    success: false,
                    error: { code: "NOT_FOUND", message: "Plan not found" },
                });
            }
            return res.status(200).json({ success: true, plan });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid plan id");
            return next(err);
        }
    }

    /** GET /api/admin/service-plans/occurrences — upcoming/completed/overdue. */
    async function listOccurrencesHandler(req, res, next) {
        try {
            const q = occurrenceListQuerySchema.parse(req.query);
            const { occurrences, total } = await servicePlanService.listOccurrences(q);
            return res.status(200).json({ success: true, occurrences, total });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid query");
            return next(err);
        }
    }

    /** PATCH /api/admin/service-plans/occurrences/:id/complete */
    async function completeOccurrenceHandler(req, res, next) {
        try {
            const id = positiveIdSchema.parse(req.params.id);
            const input = completeOccurrenceSchema.parse(req.body || {});
            const occurrence = await servicePlanService.completeOccurrence(id, input);
            return res.status(200).json({ success: true, occurrence });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid input");
            return next(err);
        }
    }

    /** PATCH /api/admin/service-plans/:id/cancel */
    async function cancelPlanHandler(req, res, next) {
        try {
            const id = positiveIdSchema.parse(req.params.id);
            const plan = await servicePlanService.cancelPlan(id);
            return res.status(200).json({ success: true, plan });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid plan id");
            return next(err);
        }
    }

    /** POST /api/admin/service-plans/expire — run the expiry pass. */
    async function expirePlansHandler(req, res, next) {
        try {
            const expired = await servicePlanService.expirePlansDue();
            return res.status(200).json({ success: true, expired });
        } catch (err) {
            return next(err);
        }
    }

    /** POST /api/admin/service-plans/reminders/sweep — idempotent sweep. */
    async function runSweepHandler(req, res, next) {
        try {
            const result = await servicePlanService.runReminderSweep();
            return res.status(200).json({ success: true, ...result });
        } catch (err) {
            return next(err);
        }
    }

    /** GET /api/admin/service-plans/reminders — ledger visibility. */
    async function listRemindersHandler(req, res, next) {
        try {
            const q = planListQuerySchema.pick({ bookingId: true, limit: true, offset: true }).parse(req.query);
            const reminders = await servicePlanService.listReminders(q);
            return res.status(200).json({ success: true, reminders });
        } catch (err) {
            if (err instanceof ZodError) return validationError(res, err, "Invalid query");
            return next(err);
        }
    }

    return {
        createPlanHandler,
        listPlansHandler,
        getPlanHandler,
        listOccurrencesHandler,
        completeOccurrenceHandler,
        cancelPlanHandler,
        expirePlansHandler,
        runSweepHandler,
        listRemindersHandler,
    };
}

module.exports = { createServicePlanController };
