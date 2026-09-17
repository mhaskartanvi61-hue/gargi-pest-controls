/**
 * V4-P5 admin service-plan routes (JWT guard applied by the admin router).
 *
 *   POST /api/admin/service-plans                          — create plan
 *   GET  /api/admin/service-plans                          — list plans
 *   GET  /api/admin/service-plans/occurrences              — occurrence views
 *   PATCH /api/admin/service-plans/occurrences/:id/complete — mark completed
 *   PATCH /api/admin/service-plans/:id/cancel              — cancel plan
 *   POST /api/admin/service-plans/expire                   — expiry pass
 *   POST /api/admin/service-plans/reminders/sweep          — idempotent sweep
 *   GET  /api/admin/service-plans/reminders                — ledger
 *   GET  /api/admin/service-plans/:id                      — detail (LAST)
 */

const express = require("express");
const { createServicePlanController } = require("../controllers/service-plan.controller");

function createServicePlanRouter(servicePlanService) {
    const router = express.Router();
    const c = createServicePlanController(servicePlanService);

    router.post("/", express.json({ limit: "8kb" }), c.createPlanHandler);
    router.get("/", c.listPlansHandler);
    router.get("/occurrences", c.listOccurrencesHandler);
    router.patch("/occurrences/:id/complete", express.json({ limit: "4kb" }), c.completeOccurrenceHandler);
    router.post("/expire", c.expirePlansHandler);
    router.post("/reminders/sweep", c.runSweepHandler);
    router.get("/reminders", c.listRemindersHandler);
    router.patch("/:id/cancel", express.json({ limit: "2kb" }), c.cancelPlanHandler);
    router.get("/:id", c.getPlanHandler);

    return router;
}

module.exports = { createServicePlanRouter };
