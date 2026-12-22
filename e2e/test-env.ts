/**
 * The test environment: the settings the suite needs before any backend
 * module is loaded (the backend reads them at import time).
 *
 * The suite gets its own consumers: a deployment that runs against the
 * same NATS would otherwise split the messages with the suite, and the
 * side effects would land in the other database.
 * (The consumer-name mock lives in e2e/preload.ts, which must register it
 * before any backend import; test-env is imported by preload.)
 */
import { acquireTestLock } from "./test-lock";
import { testDatabase } from "../db/test-database";

// A database of its own for this file, dropped by the preload's afterAll.
export const database = await testDatabase();
process.env.DATABASE_URL = database.url;

// The object store is S3-required (compose RustFS). These must come before
// any backend import: Bun's global `s3` client reads them at first use, and
// the backend modules initialize on import.
process.env.S3_BUCKET ??= "benemetrics";
process.env.S3_ENDPOINT ??= "http://localhost:9100";
process.env.S3_ACCESS_KEY_ID ??= "rustfsadmin";
process.env.S3_SECRET_ACCESS_KEY ??= "rustfsadmin";
process.env.S3_REGION ??= "us-east-1";
// The compose defaults: the suite talks to the same NATS the dev deployment
// uses.
process.env.NATS_SERVERS ??= "nats://localhost:4222";
process.env.NATS_AUTH_USER ??= "sentries-auth";
process.env.NATS_AUTH_PASSWORD ??= "sentries-dev-auth-pass";
process.env.REDIS_URL ??= "redis://localhost:6379/15";
// The OFREP stream's keepalive (and its key re-check) every 200ms instead
// of every 20s, so stream tests see a ping without waiting.
process.env.OFREP_PING_INTERVAL_MS ??= "200";
process.env.SECRETS_ENCRYPTION_KEY ??= "ZGV2LW9ubHktc2VjcmV0cy1lbmNyeXB0aW9uLWtleSE=";

// Serialize concurrent test processes before touching the shared Redis +
// NATS streams/consumers. This must run before the flush/purge below and
// before any backend module (which starts consuming on import) is loaded.
// The env assignments above are synchronous so the NATS client reads the
// credentials even if sibling imports are evaluated while this awaits.
await acquireTestLock();

const { redis } = await import("bun");
await redis.flushdb();

// Purge NATS streams and (re)create the test consumers BEFORE any backend
// module loads: backend/consumer.ts starts consuming on import, so stale
// messages from a previous file must be gone first. Uses the internal
// admin credentials (the backend's config user lacks management perms).
{
  const { connect } = await import("@nats-io/transport-node");
  const { jetstreamManager } = await import("@nats-io/jetstream");
  const nats = await connect({
    servers: process.env.NATS_SERVERS,
    user: process.env.CLICKHOUSE_NATS_USER ?? "sentries-internal",
    pass: process.env.CLICKHOUSE_NATS_PASSWORD ?? "sentries-dev-internal-pass",
  });
  const manager = await jetstreamManager(nats);
  const consumer = { deliver_policy: "all", ack_policy: "explicit" } as const;
  const { STREAM_CONSUMERS } = await import("../backend/stream-consumers.ts");
  // Delete both the real and test names: a workqueue stream rejects a
  // second consumer on the same filter, so a vestigial real consumer
  // (from before the NODE_ENV prefix) would block creating the test one.
  const stale = [
    ["QUEUE", "benemetrics-backend-consumer-notifications"],
    ["QUEUE", "benemetrics-backend-consumer-app-purges"],
    ["QUEUE", "benemetrics-backend-consumer-app-deletes"],
    ["QUEUE", "benemetrics-backend-consumer-project-deletes"],
    ["QUEUE", "benemetrics-backend-consumer-project-duplicates"],
    ["CONSUMERS", "benemetrics-backend-consumer-events"],
  ] as const;
  for (const [stream, name] of stale) {
    try {
      await manager.consumers.delete(stream, name);
    } catch {
      // Missing consumer: nothing to reset.
    }
  }
  await import("../backend/nats");
  await manager.streams.purge("CONSUMERS");
  await manager.streams.purge("DLQ");
  await manager.streams.purge("QUEUE");
  for (const [stream, name, subject] of [
    ["CONSUMERS", "clickhouse-events", "benemetrics.events.*.*"],
    ["CONSUMERS", "clickhouse-metrics", "benemetrics.metrics"],
    ["CONSUMERS", "clickhouse-flag-exposures", "benemetrics.flags.exposures"],
    ["CONSUMERS", "clickhouse-flag-metrics", "benemetrics.flags.metrics"],
    ["CONSUMERS", "clickhouse-llm-calls", "benemetrics.llm.calls"],
    ["CONSUMERS", "clickhouse-llm-scores", "benemetrics.llm.scores"],
    ["CONSUMERS", STREAM_CONSUMERS.events, "benemetrics.events.*.*"],
    ["QUEUE", STREAM_CONSUMERS.notifications, "snotify.deliver"],
  ] as const) {
    try {
      await manager.consumers.delete(stream, name);
    } catch {
      // Missing consumer: nothing to reset.
    }
    try {
      await manager.consumers.add(stream, {
        durable_name: name,
        filter_subject: subject,
        ...consumer,
      });
    } catch {
      // Already exists: nothing to do.
    }
  }
  await nats.close();
}
