import { connect } from "@nats-io/transport-node";
import {
  AckPolicy,
  jetstreamManager,
  RetentionPolicy,
} from "@nats-io/jetstream";
import { env } from "bun";
import { STREAM_CONSUMERS } from "./stream-consumers";
import { natsEvents } from "clickhouse/schema/events";
import { natsFlagExposures } from "clickhouse/schema/flag-exposures";
import { natsFlagMetrics } from "clickhouse/schema/flag-metrics";
import { natsMetrics } from "clickhouse/schema/metrics";

class Bucket {
  private buffers = new Map<string, unknown[]>();
  private timer: ReturnType<typeof setInterval>;
  private stopped = false;
  private inflight = new Set<Promise<void>>();

  constructor() {
    this.timer = setInterval(() => {
      const task = this.commit().catch((error) => {
        // A close during shutdown cancels in-flight publishes; that is
        // expected, so only report real publish failures.
        if (!this.stopped) console.error("[nats] publish failed:", error);
      });
      this.inflight.add(task);
      void task.finally(() => this.inflight.delete(task));
    }, 100);
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.buffers.clear();
  }

  async drain(): Promise<void> {
    await Promise.allSettled([...this.inflight]);
  }

  private commit = async () => {
    const pending = [...this.buffers];
    this.buffers = new Map();
    for (const [subject, batch] of pending) {
      if (batch.length === 0) continue;
      // JSONEachRow: one object per line. Samples arrive batched per
      // ingest (arrays), so flatten first — otherwise two ingests
      // sharing a tick merge into an unparsable multi-line array
      // batch that ClickHouse drops.
      await natsStream.publish(
        subject,
        batch
          .flatMap((event) => (Array.isArray(event) ? event : [event]))
          .map((row) => JSON.stringify(row))
          .join("\n"),
      );
    }
  };

  push(subject: string, data: unknown): void {
    const batch = this.buffers.get(subject);
    if (batch) batch.push(data);
    else this.buffers.set(subject, [data]);
  }
}

export const TOPICS = {
  EVENTS: "benemetrics.events",
  ISSUES: "benemetrics.issues",
  METRICS: "benemetrics.metrics",
  FLAG_EXPOSURES: natsFlagExposures.spec.subject,
  FLAG_METRICS: natsFlagMetrics.spec.subject,
  FLAGS_CHANGED: "flags.changed",
  NOTIFY: "snotify.deliver",
  APP_PURGE: "benemetrics.apps.purge",
};

export { STREAM_CONSUMERS as CONSUMERS };

export const STREAMS = {
  CONSUMERS: "CONSUMERS",
  QUEUE: "QUEUE",
  DLQ: "DLQ",
};

export const nats = await connect({
  servers: env.NATS_SERVERS,
  user: env.NATS_AUTH_USER,
  pass: env.NATS_AUTH_PASSWORD,
});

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

await ensureStream({
  name: "CONSUMERS",
  subjects: [
    `${TOPICS.EVENTS}.*.*`,
    TOPICS.METRICS,
    TOPICS.FLAG_EXPOSURES,
    TOPICS.FLAG_METRICS,
  ],
  allow_batched: true,
  retention: RetentionPolicy.Interest,
});

const YEAR_NS = 365 * 24 * 60 * 60 * 1_000_000_000;

// QUEUE. The duplicate window covers event redelivery: an issue alert
// published before its ingestion transaction failed is republished with the
// same message id when the event is retried, and NATS drops the copy.
await ensureStream({
  name: "QUEUE",
  subjects: [TOPICS.NOTIFY, TOPICS.APP_PURGE],
  retention: RetentionPolicy.Workqueue,
  max_age: YEAR_NS,
  allow_atomic: true,
  allow_batched: true,
  duplicate_window: 70 * 60 * 1_000_000_000,
});

// DLQ: only the notification consumer's advisories. The DLQ routes resolve
// every entry against the QUEUE stream.
await ensureStream({
  name: "DLQ",
  allow_direct: true,
  subjects: [
    `$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.${STREAMS.QUEUE}.${STREAM_CONSUMERS.notifications}`,
  ],
  retention: RetentionPolicy.Limits,
  max_age: YEAR_NS,
});

export const natsStream = manager.jetstream();

// Durable consumers for the backend consumers (consumer.ts) and the
// ClickHouse engine tables. JetStream validates that stream and consumer
// names do not contain dots, so these names are dot-free. Idempotent:
// re-running against existing consumers reconciles their config.
const consumerConfigs: Array<{
  stream: string;
  name: string;
  subject: string;
  maxDeliver?: number;
}> = [
  {
    stream: STREAMS.CONSUMERS,
    name: STREAM_CONSUMERS.events,
    subject: `${TOPICS.EVENTS}.*.*`,
  },
  {
    stream: STREAMS.QUEUE,
    name: STREAM_CONSUMERS.notifications,
    subject: TOPICS.NOTIFY,
    maxDeliver: 5,
  },
  // No max_deliver: a purge is put back (nak with a delay) until it is due
  // and retried until it succeeds.
  {
    stream: STREAMS.QUEUE,
    name: STREAM_CONSUMERS.appPurges,
    subject: TOPICS.APP_PURGE,
  },
  // Every ClickHouse NATS engine table pulls from its own durable consumer.
  // ClickHouse never creates it, and the engine table attaches by name at
  // ClickHouse init, so it is created here, before.
  ...[natsEvents, natsMetrics, natsFlagExposures, natsFlagMetrics].map(
    ({ spec }) => ({
      stream: STREAMS.CONSUMERS,
      name: spec.consumer,
      subject: spec.subject,
    }),
  ),
];
for (const { stream, name, subject, maxDeliver } of consumerConfigs) {
  const config = {
    durable_name: name,
    filter_subject: subject,
    ack_policy: AckPolicy.Explicit,
    ...(maxDeliver !== undefined ? { max_deliver: maxDeliver } : {}),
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

export const events = new Bucket();

export const metrics = new Bucket();

/**
 * Closes the shared connection and stops the batch timers. The test preload
 * re-imports this module per file; leaving the connection open keeps the
 * previous file's outstanding pull requests alive server-side, so a message
 * published in the next file can be delivered to a dead inbox and only
 * redelivered after the consumer's ack wait.
 */
export async function closeNats(): Promise<void> {
  events.stop();
  metrics.stop();
  await Promise.all([events.drain(), metrics.drain()]);
  await nats.close();
}
