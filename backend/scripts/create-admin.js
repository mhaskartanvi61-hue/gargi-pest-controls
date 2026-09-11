/**
 * V3-P1 admin provisioning — creates or updates an admin account.
 *
 * Usage (NEVER commit the password; never pass it as a CLI argument):
 *   ADMIN_PASSWORD='...' node backend/scripts/create-admin.js <username>
 *
 * - Username: 3-80 chars, lowercase letters/digits/dot/dash/underscore.
 * - Password: read from ADMIN_PASSWORD env var only (min 12 chars).
 * - Hashes with scrypt (per-user salt) and stores ONLY the hash.
 * - Existing username: updates the password hash + updated_at (and reactivates).
 *
 * Requires DATABASE_URL (real database only — no mocks).
 */

const { Pool } = require("pg");
const { hashPassword } = require("../src/services/auth.service");

async function main() {
    const username = process.argv[2];
    const password = process.env.ADMIN_PASSWORD;

    if (!username || !/^[a-z0-9._-]{3,80}$/.test(username)) {
        console.error(
            "Usage: ADMIN_PASSWORD=... node backend/scripts/create-admin.js <username>\n" +
            "Username must be 3-80 chars: lowercase letters, digits, dot, dash, underscore."
        );
        process.exit(1);
    }
    if (!password) {
        console.error("ADMIN_PASSWORD environment variable is required (min 12 characters).");
        process.exit(1);
    }
    if (password.length < 12) {
        console.error("Password must be at least 12 characters.");
        process.exit(1);
    }

    require("dotenv").config();
    if (!process.env.DATABASE_URL) {
        console.error("DATABASE_URL is not configured. See backend/.env.example.");
        process.exit(1);
    }

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
        const hash = hashPassword(password);
        const result = await pool.query(
            `
            INSERT INTO admins (username, password_hash, active)
            VALUES ($1, $2, true)
            ON CONFLICT (username)
            DO UPDATE SET password_hash = EXCLUDED.password_hash,
                          active = true,
                          updated_at = now()
            RETURNING id, username, active, created_at, updated_at
            `,
            [username, hash]
        );
        const row = result.rows[0];
        console.log(`Admin account provisioned: id=${row.id} username=${row.username} active=${row.active}`);
    } finally {
        await pool.end();
    }
}

main().catch((err) => {
    console.error("Failed to provision admin:", err.message);
    process.exit(1);
});
