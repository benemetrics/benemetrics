/**
 * Unit test preload: our code alone, every service out of reach, so files
 * run in parallel in milliseconds.
 *
 * - Postgres and NATS connect on import, so their modules are replaced:
 *   `db` throws on any use (stub the DAO, or spy on `db.transaction`), and `nats` keeps its
 *   constants with throwing calls (stub `natsStream.publish` and the like).
 * - Redis, ClickHouse, S3 and the identity provider point at a closed port
 *   or at none, so a call a test did not stub fails at once.
 * - Redis is stubbed for every test as an empty cache: `cached` loads each
 *   field, `forget` does nothing. A test spies on them again to check them.
 *
 * Every spy is restored after each test. Registered by `test:unit`.
 */
import { precompile } from "@ark/aot/bun";
import { afterEach, beforeEach, mock, spyOn } from "bun:test";

Bun.plugin(precompile());
await import("../arktype-config");

process.env.REDIS_URL = "redis://127.0.0.1:1";
process.env.S3_ENDPOINT = "http://127.0.0.1:1";
process.env.CLICKHOUSE_HOST = "127.0.0.1";
process.env.CLICKHOUSE_PORT = "1";
delete process.env.OIDC_ISSUER;
delete process.env.OIDC_CLIENT_ID;

const unreachable = (service: string) => () => {
  throw new Error(`Unit tests never reach ${service}: stub the call`);
};

// `transaction` is an own (throwing) property so a test can spy on it and
// hand the callback a stub connection (spyOn cannot patch a Proxy); every
// other key falls through to a prototype that throws.
mock.module("db", () => ({
  db: Object.setPrototypeOf(
    { transaction: unreachable("Postgres") },
    new Proxy({}, { get: unreachable("Postgres") }),
  ),
  closeDb: async () => {},
}));

const topics = await import("../topics");
const { STREAM_CONSUMERS } = await import("../stream-consumers");
mock.module("../nats", () => ({
  ...topics,
  CONSUMERS: STREAM_CONSUMERS,
  nats: { publish: unreachable("NATS"), isClosed: () => true },
  manager: {
    streams: { get: unreachable("NATS") },
    direct: { getBatch: unreachable("NATS") },
  },
  natsStream: {
    publish: unreachable("NATS"),
    consumers: {},
    streams: { get: unreachable("NATS") },
  },
  live: unreachable("NATS"),
  events: { push: unreachable("NATS") },
  metrics: { push: unreachable("NATS") },
  closeNats: async () => {},
}));

const cache = await import("../cache");
beforeEach(() => {
  spyOn(cache, "cached").mockImplementation((async (
    _root: string,
    loads: Record<string, () => Promise<unknown>>,
  ) =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(loads).map(async ([field, load]) => [
          field,
          (await load()) ?? null,
        ]),
      ),
    )) as never);
  spyOn(cache, "forget").mockResolvedValue();
});
afterEach(() => {
  mock.restore();
});
