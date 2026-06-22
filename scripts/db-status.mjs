/**
 * Print Supabase/Postgres connection and migration status.
 * Use when `prisma migrate status` fails on Windows + Supabase pooler.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import pg from "pg";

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

function pgClientConfig(connectionString) {
  const url = new URL(connectionString);
  url.searchParams.delete("sslmode");
  return {
    connectionString: url.toString(),
    ssl: { rejectUnauthorized: false },
  };
}

function maskUrl(urlString) {
  try {
    const url = new URL(urlString);
    if (url.password) url.password = "****";
    return url.toString();
  } catch {
    return "(invalid URL)";
  }
}

loadEnv();

const databaseUrl = process.env.DATABASE_URL;
const directUrl = process.env.DIRECT_URL;

console.log("Database status\n");

if (!databaseUrl) {
  console.log("DATABASE_URL: missing");
} else {
  console.log("DATABASE_URL:", maskUrl(databaseUrl));
}

if (!directUrl) {
  console.log("DIRECT_URL:   missing");
} else {
  console.log("DIRECT_URL:  ", maskUrl(directUrl));
}

if (!directUrl) {
  process.exit(1);
}

const client = new pg.Client(pgClientConfig(directUrl));

try {
  await client.connect();
  console.log("\nConnection: OK");

  const { rows: versionRows } = await client.query("SELECT version()");
  console.log("Server:    ", versionRows[0].version.split(",")[0]);

  const { rows: tableRows } = await client.query(`
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename NOT LIKE 'pg_%'
    ORDER BY tablename
  `);

  console.log(`\nTables (${tableRows.length}):`);
  for (const row of tableRows) {
    console.log(`  - ${row.tablename}`);
  }

  const migrationsDir = "prisma/migrations";
  const localMigrations = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const { rows: appliedRows } = await client.query(`
    SELECT migration_name, finished_at
    FROM "_prisma_migrations"
    WHERE rolled_back_at IS NULL
    ORDER BY finished_at
  `).catch(() => ({ rows: [] }));

  const applied = new Set(appliedRows.map((row) => row.migration_name));

  console.log(`\nMigrations (${appliedRows.length}/${localMigrations.length} applied):`);
  for (const name of localMigrations) {
    const marker = applied.has(name) ? "applied" : "pending";
    console.log(`  - ${name}: ${marker}`);
  }

  const pending = localMigrations.filter((name) => !applied.has(name));
  if (pending.length > 0) {
    console.log("\nRun `npm run setup` to apply pending migrations.");
    process.exitCode = 1;
  } else {
    console.log("\nDatabase is up to date.");
  }
} catch (error) {
  console.error("\nConnection: FAILED");
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
