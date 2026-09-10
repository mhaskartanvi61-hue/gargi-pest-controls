import { describe, it, expect } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";

const app = buildApp();

describe("GET /api/health", () => {
    it("returns healthy status without exposing configuration", async () => {
        const res = await request(app).get("/api/health");

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.service).toBe("Gargi Pest Controls API");
        expect(res.body.status).toBe("healthy");
        expect(res.body.database).toBeTypeOf("string");
        expect(JSON.stringify(res.body)).not.toMatch(/database_url|postgres:\/\//i);
    });

    it("allows requests from the configured local frontend origin", async () => {
        const res = await request(app)
            .get("/api/health")
            .set("Origin", "http://localhost:8137");

        expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:8137");
    });

    it("does not emit CORS headers for unknown origins", async () => {
        const res = await request(app)
            .get("/api/health")
            .set("Origin", "https://evil.example.com");

        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("returns 404 JSON for unknown endpoints", async () => {
        const res = await request(app).get("/api/nope");

        expect(res.status).toBe(404);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe("NOT_FOUND");
    });
});
