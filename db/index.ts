import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";
import { cleanupLegacyOrphans } from "./upgrade-cleanup";

// The Postgres at DATABASE_URL, migrated at boot. Each test file points it at
// a database of its own (db/test-database.ts).
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
export const db = drizzle(process.env.DATABASE_URL);
const attempts = Number(process.env.INIT_RETRY_ATTEMPTS) || 5;
const delayMs = Number(process.env.INIT_RETRY_DELAY_MS) || 1000;
let migrationConnection: Awaited<ReturnType<typeof db.$client.reserve>>;
for (let attempt = 1; ; attempt++) {
  try {
    migrationConnection = await db.$client.reserve();
    break;
  } catch (error) {
    if (attempt >= attempts) throw error;
    console.error(
      `[db] Postgres is not ready, retrying (${attempt}/${attempts}): ${error instanceof Error ? error.message : error}`,
    );
    await Bun.sleep(delayMs);
  }
}
try {
  await migrationConnection`SELECT pg_advisory_lock(hashtext('benemetrics-postgres-migrations'))`;
  await cleanupLegacyOrphans(migrationConnection);
  await migrate(db, { migrationsFolder: `${import.meta.dir}/migrations` });
} finally {
  try {
    await migrationConnection`SELECT pg_advisory_unlock(hashtext('benemetrics-postgres-migrations'))`;
  } finally {
    migrationConnection.release();
  }
}

export type DbConn =
  | typeof db
  | Parameters<Parameters<typeof db.transaction>[0]>[0];

export const closeDb = () => db.$client.close();
