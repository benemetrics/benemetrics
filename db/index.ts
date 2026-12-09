import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";

// The Postgres at DATABASE_URL, migrated at boot. Each test file points it at
// a database of its own (db/test-database.ts).
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
export const db = drizzle(process.env.DATABASE_URL);
await migrate(db, { migrationsFolder: `${import.meta.dir}/migrations` });

export type DbConn =
  | typeof db
  | Parameters<Parameters<typeof db.transaction>[0]>[0];

export const closeDb = () => db.$client.close();
