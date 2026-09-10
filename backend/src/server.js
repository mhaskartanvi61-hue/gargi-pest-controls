const { buildApp } = require("./app");
const { env } = require("./config/env");
const { closePool } = require("./db/database");

const app = buildApp();
const server = app.listen(env.port, () => {
    console.log(`Gargi Pest Controls API listening on http://localhost:${env.port}`);
});

async function shutdown(signal) {
    console.log(`\n${signal} received — shutting down`);
    server.close(async () => {
        await closePool();
        process.exit(0);
    });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
