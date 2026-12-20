import { connect } from "@nats-io/transport-node";
import {
  AckPolicy,
  DeliverPolicy,
  jetstreamManager,
  RetentionPolicy,
  StorageType,
} from "@nats-io/jetstream";
import { env } from "bun";
import { STREAM_CONSUMERS } from "./stream-consumers";
import { natsEvents } from "clickhouse/schema/events";
import { natsFlagExposures } from "clickhouse/schema/flag-exposures";
import { natsFlagMetrics } from "clickhouse/schema/flag-metrics";
import { natsMetrics } from "clickhouse/schema/metrics";
import { MAX_DELIVERIES, STREAMS, TOPICS } from "./topics";
import { Bucket } from "./nats-bucket";

export { MAX_DELIVERIES, STREAMS, TOPICS } from "./topics";
export { STREAM_CONSUMERS as CONSUMERS };

const backlogMb = Number(env.INGEST_BACKLOG_MB || 1024);
if (!(backlogMb >= 1)) throw new Error(`INGEST_BACKLOG_MB must be a number of at least 1, got "${env.INGEST_BACKLOG_MB}"`);
const packBytes = Math.floor(Math.min(1_048_576, (backlogMb * 1_048_576) / 500));
const maxAckPending = Math.round((backlogMb * 1_048_576) / packBytes);

// `waitOnFirstConnect` never gives up, so the attempts are counted here.
const attempts = Number(env.INIT_RETRY_ATTEMPTS) || 5;
const delayMs = Number(env.INIT_RETRY_DELAY_MS) || 1000;
export const nats = await (async () => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await connect({
        servers: env.NATS_SERVERS,
        user: env.NATS_AUTH_USER,
        pass: env.NATS_AUTH_PASSWORD,
      });
    } catch (error) {
      if (attempt >= attempts) throw error;
      console.error(
        `[nats] NATS is not ready, retrying (${attempt}/${attempts}): ${error instanceof Error ? error.message : error}`,
      );
      await Bun.sleep(delayMs);
    }
  }
})();

export const manager = await jetstreamManager(nats);

// Reconcile the stream configs on every boot: `add` is a no-op when the
// stream exists with the same shape, while `update` applies config changes
// such as the duplicate window.
async function ensureStream(
  config: Parameters<typeof manager.streams.add>[0],
): Promise<void> {
  try {
    await manager.streams.add(config);
  } catch (err) {
    if (
      !(err instanceof Error) ||
      !/already exists|already in use|name already/i.test(err.message)
    ) {
      throw err;
    }
  }
  await manager.streams.update(config.name, config);
}

const YEAR_NS = 365 * 24 * 60 * 60 * 1_000_000_000;

await ensureStream({
  name: "CONSUMERS",
  subjects: [
    `${TOPICS.EVENTS}.*.*`,
    TOPICS.METRICS,
    TOPICS.FLAG_EXPOSURES,
    TOPICS.FLAG_METRICS,
    TOPICS.LLM_CALLS,
    TOPICS.LLM_SCORES,
  ],
  allow_batched: true,
  retention: RetentionPolicy.Interest,
  max_age: YEAR_NS,
});

// QUEUE. The duplicate window covers event redelivery: an issue alert
// published before its ingestion transaction failed is republished with the
// same message id when the event is retried, and NATS drops the copy.
await ensureStream({
  name: "QUEUE",
  subjects: [TOPICS.NOTIFY],
  retention: RetentionPolicy.Workqueue,
  max_age: YEAR_NS,
  allow_atomic: true,
  allow_batched: true,
  duplicate_window: 70 * 60 * 1_000_000_000,
});

// DLQ: the max-deliveries advisories of the notification and events consumers.
// The DLQ routes resolve each entry against the stream of its consumer.
await ensureStream({
  name: "DLQ",
  allow_direct: true,
  subjects: [MAX_DELIVERIES.notifications, MAX_DELIVERIES.events],
  retention: RetentionPolicy.Limits,
  max_age: YEAR_NS,
});

// LIVE: what the browser's live views read, per app, as JSON lines: the
// issue tracker's batches on `benemetrics.live.issues.<appId>` and the
// ingested events (as the event routes return them) on
// `benemetrics.live.events.<appId>`, and an AI suggestion's pieces on
// `benemetrics.live.suggestions.<appId>.<issueId>`. A reader that reconnects resumes from
// the last line it saw, so it is kept 5 minutes; past the byte cap the
// oldest messages go, since live views are best effort.
await ensureStream({
  name: "LIVE",
  subjects: [`${TOPICS.LIVE}.*.*`, `${TOPICS.LIVE}.suggestions.*.*`],
  retention: RetentionPolicy.Limits,
  storage: StorageType.Memory,
  max_age: 5 * 60 * 1_000_000_000,
  max_bytes: 256 * 1024 * 1024,
});

export const natsStream = manager.jetstream();

/**
 * A live stream: the LIVE messages on `subject` from `since` (or now), each
 * a run of JSON lines, yielded as stored. Its own ordered consumer reads
 * them as the response is pulled, so a slow reader slows only itself. The
 * first line, `{ receivedAt }`, is the start time, sent at once (Elysia sends
 * the headers with the first chunk): a client whose stream ends before any
 * message resumes from there. A reconnect passes the receivedAt of the last
 * line it read and gets everything since, a repeat included. Each stream
 * ends after 5 minutes, so the reconnect passes the token and access checks
 * again. A client that leaves aborts `signal`: the stream ends at once and its
 * consumer is deleted, since the server keeps an abandoned one for about ten
 * minutes and refuses new ones past 1000 per stream.
 */
export async function* live(
  subject: string,
  since = new Date().toISOString(),
  signal?: AbortSignal,
) {
  const consumer = await natsStream.consumers.get("LIVE", {
    filter_subjects: subject,
    deliver_policy: DeliverPolicy.StartTime,
    opt_start_time: since,
  });
  const messages = await consumer.consume();
  const timer = setTimeout(() => messages.stop(), 300_000);
  if (signal?.aborted) messages.stop();
  else signal?.addEventListener("abort", () => messages.stop());
  try {
    yield new TextEncoder().encode(`${JSON.stringify({ receivedAt: since })}\n`);
    for await (const message of messages) yield message.data;
  } finally {
    clearTimeout(timer);
    messages.stop();
    await consumer.delete().catch(() => {});
  }
}

// Durable consumers for the backend consumers (consumer.ts) and the
// ClickHouse engine tables. JetStream validates that stream and consumer
// names do not contain dots, so these names are dot-free. Idempotent:
// re-running against existing consumers reconciles their config.
const consumerConfigs: Array<{
  stream: string;
  name: string;
  subject: string;
  maxDeliver?: number;
  maxAckPending?: number;
}> = [
  {
    stream: STREAMS.CONSUMERS,
    name: STREAM_CONSUMERS.events,
    subject: `${TOPICS.EVENTS}.*.*`,
    maxDeliver: 100,
  },
  {
    stream: STREAMS.QUEUE,
    name: STREAM_CONSUMERS.notifications,
    subject: TOPICS.NOTIFY,
    maxDeliver: 5,
  },
  // Every ClickHouse NATS engine table pulls from its own durable consumer.
  // ClickHouse never creates it, and the engine table attaches by name at
  // ClickHouse init, so it is created here, before.
  ...[natsEvents, natsMetrics, natsFlagExposures, natsFlagMetrics].map(
    ({ spec }) => ({
      stream: STREAMS.CONSUMERS,
      name: spec.consumer,
      subject: spec.subject,
      maxAckPending,
    }),
  ),
];
for (const { stream, name, subject, maxDeliver, maxAckPending } of consumerConfigs) {
  const config = {
    durable_name: name,
    filter_subject: subject,
    ack_policy: AckPolicy.Explicit,
    ...(maxDeliver !== undefined ? { max_deliver: maxDeliver } : {}),
    ...(maxAckPending !== undefined ? { max_ack_pending: maxAckPending } : {}),
  };
  try {
    await manager.consumers.add(stream, config);
  } catch (error) {
    // The consumer may already exist (deployment restart, or the test
    // harness pre-creating it before the backend imports). Reconcile the
    // config instead of crashing the boot.
    if (
      error instanceof Error &&
      error.message.includes("consumer already exists")
    ) {
      await manager.consumers.update(stream, name, config);
    } else {
      throw error;
    }
  }
}

export const events = new Bucket((subject, payload) => natsStream.publish(subject, payload), () => nats.info?.max_payload ?? 1_048_576, packBytes);

export const metrics = new Bucket((subject, payload) => natsStream.publish(subject, payload), () => nats.info?.max_payload ?? 1_048_576, packBytes);

/**
 * Closes the shared connection and stops the batch timers. The test preload
 * re-imports this module per file; leaving the connection open keeps the
 * previous file's outstanding pull requests alive server-side, so a message
 * published in the next file can be delivered to a dead inbox and only
 * redelivered after the consumer's ack wait.
 */
export async function closeNats(): Promise<void> {
  await Promise.all([events.stop(), metrics.stop()]);
  await nats.close();
}
