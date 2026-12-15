/**
 * DAO test preload: the DAOs' SQL against a real Postgres database of this
 * file's own (see db/test-database.ts), so files run in parallel. Nothing
 * else runs: no NATS, Redis or ClickHouse. Registered by `test:dao`.
 */
import { afterAll } from "bun:test";
import { testDatabase } from "../test-database";

const database = await testDatabase();
process.env.DATABASE_URL = database.url;
const { closeDb } = await import("db");

afterAll(async () => {
  await closeDb();
  await database.drop();
});
