/**
 * Applies Prisma migrations via a direct Postgres connection.
 *
 * `prisma migrate deploy` uses the schema engine, which can crash on Windows
 * when DIRECT_URL points at Supabase's session pooler. This script applies
 * pending migration SQL files and records them in `_prisma_migrations`.
 */
import { createHash, randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import pg from "pg";

const MIGRATIONS_DIR = "prisma/migrations";

function loadEnv() {
  const envPath = resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) return;

  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;

    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadEnv();

const directUrl = process.env.DIRECT_URL;
if (!directUrl) {
  console.error("DIRECT_URL is required for migrations.");
  process.exit(1);
}

function pgClientConfig(connectionString) {
  const url = new URL(connectionString);
  url.searchParams.delete("sslmode");
  return {
    connectionString: url.toString(),
    ssl: { rejectUnauthorized: false },
  };
}

function tryPrismaMigrateDeploy() {
  try {
    execSync("npx prisma migrate deploy", { stdio: "pipe" });
    console.log("Migrations applied via prisma migrate deploy.");
    return true;
  } catch {
    return false;
  }
}

function listMigrationDirs() {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

async function ensureMigrationsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      "id" VARCHAR(36) PRIMARY KEY,
      "checksum" VARCHAR(64) NOT NULL,
      "finished_at" TIMESTAMPTZ,
      "migration_name" VARCHAR(255) NOT NULL,
      "logs" TEXT,
      "rolled_back_at" TIMESTAMPTZ,
      "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "applied_steps_count" INTEGER NOT NULL DEFAULT 0
    );
  `);
}

async function isMigrationApplied(client, migrationName) {
  const { rows } = await client.query(
    `SELECT 1 FROM "_prisma_migrations" WHERE "migration_name" = $1 LIMIT 1`,
    [migrationName],
  );
  return rows.length > 0;
}

async function recordMigration(client, migrationName, checksum) {
  await client.query(
    `INSERT INTO "_prisma_migrations"
      ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count")
     VALUES ($1, $2, NOW(), $3, NOW(), 1)`,
    [randomUUID(), checksum, migrationName],
  );
}

async function applyMigrationsWithPg() {
  const client = new pg.Client(pgClientConfig(directUrl));

  await client.connect();
  await ensureMigrationsTable(client);

  for (const migrationName of listMigrationDirs()) {
    const sqlPath = join(MIGRATIONS_DIR, migrationName, "migration.sql");
    if (!existsSync(sqlPath)) continue;

    if (await isMigrationApplied(client, migrationName)) {
      console.log(`Migration ${migrationName} already applied, skipping.`);
      continue;
    }

    const sql = readFileSync(sqlPath, "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");

    console.log(`Applying migration ${migrationName}...`);
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await recordMigration(client, migrationName, checksum);
      await client.query("COMMIT");
      console.log(`Applied migration ${migrationName}.`);
    } catch (error) {
      await client.query("ROLLBACK");

      // Tables may already exist from a prior manual/partial apply.
      if (error.code === "42P07") {
        console.warn(
          `Migration ${migrationName} objects already exist; recording as applied.`,
        );
        await recordMigration(client, migrationName, checksum);
        continue;
      }

      throw error;
    }
  }

  await client.end();
}

if (tryPrismaMigrateDeploy()) {
  process.exit(0);
}

console.warn(
  "prisma migrate deploy unavailable; applying migrations via DIRECT_URL...",
);
await applyMigrationsWithPg();
console.log("All migrations applied.");
