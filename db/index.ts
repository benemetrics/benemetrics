import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";
import { cleanupLegacyOrphans } from "./upgrade-cleanup";

// The Postgres at DATABASE_URL, migrated at boot. Each test file points it at
// a database of its own (db/test-database.ts).
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
export const db = drizzle(process.env.DATABASE_URL);
const migrationConnection = await db.$client.reserve();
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
