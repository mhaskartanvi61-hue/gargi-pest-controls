/**
 * Applies a SQL migration file through the app's pg connection.
 * Usage: node scripts/apply-migration.js <path-to-sql>
 * (psql is not available on this machine — same SQL, executed via node-pg.)
 */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

async function main() {
    const file = process.argv[2];
    if (!file) {
        console.error("Usage: node scripts/apply-migration.js <path-to-sql>");
        process.exit(1);
    }
    const sqlPath = path.resolve(process.cwd(), file);
    const sql = fs.readFileSync(sqlPath, "utf8");

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
        await pool.query(sql);
        console.log(`APPLIED: ${file}`);
    } catch (err) {
        console.error(`FAILED: ${file}`);
        console.error(err.message);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}

main();
