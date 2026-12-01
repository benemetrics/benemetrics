import { PGlite } from "@electric-sql/pglite";
import { drizzle as pgliteDrizzle } from "drizzle-orm/pglite";
import { migrate as pgliteMigrate } from "drizzle-orm/pglite/migrator";
import { drizzle as pgDrizzle } from "drizzle-orm/bun-sql";
import { migrate as pgMigrate } from "drizzle-orm/bun-sql/migrator";
type Database = ReturnType<typeof pgliteDrizzle>;

export type DbConn =
  Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

const migrationsFolder = `${import.meta.dir}/migrations`;

let pgliteClient: PGlite | null = null;

export const db: Database = await (async () => {
  if (process.env.NODE_ENV !== "test" && process.env.DATABASE_URL) {
    const db = pgDrizzle(process.env.DATABASE_URL);
    await pgMigrate(db, { migrationsFolder });
    return db as unknown as Database;
  }
  if (process.env.NODE_ENV === "test") pgliteClient = new PGlite();
  else {
    // Dev keeps one on-disk client across hot reloads.
    const slot = globalThis as unknown as Record<symbol, PGlite | undefined>;
    const key = Symbol.for("benemetrics.db.pgliteClient");
    if (!slot[key] || slot[key].closed)
      slot[key] = new PGlite({ dataDir: "./.pglite" });
    pgliteClient = slot[key];
  }
  const db = pgliteDrizzle({ client: pgliteClient });
  await pgliteMigrate(db, { migrationsFolder });
  return db;
})();

export async function closeDb(): Promise<void> {
  if (!pgliteClient) return;
  const client = pgliteClient;
  pgliteClient = null;
  await client.close();
}
