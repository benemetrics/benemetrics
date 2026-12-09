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
      // JSONEachRow: one object per line, each ending in a newline, so the
      // messages of a live stream concatenate into lines too. Samples arrive
      // batched per ingest (arrays), so flatten first — otherwise two
      // ingests sharing a tick merge into an unparsable multi-line array
      // batch that ClickHouse drops.
      await natsStream.publish(
        subject,
        batch
          .flatMap((event) => (Array.isArray(event) ? event : [event]))
          .map((row) => `${JSON.stringify(row)}\n`)
          .join(""),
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
  LIVE: "benemetrics.live",
  METRICS: "benemetrics.metrics",
  FLAGS_CHANGED: "flags.changed",
  FLAGS_PING: "flags.ping",
  NOTIFY: "snotify.deliver",
  APP_PURGE: "benemetrics.apps.purge",
  APP_DELETE: "benemetrics.apps.delete",
  PROJECT_DELETE: "benemetrics.projects.delete",
  PROJECT_DUPLICATE: "benemetrics.projects.duplicate",
};

export const FLAG_CHANGE_SUBJECT = TOPICS.FLAGS_CHANGED;
export const FLAG_PING = TOPICS.FLAGS_PING;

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
  subjects: [`${TOPICS.EVENTS}.*.*`, TOPICS.METRICS],
  allow_batched: true,
  retention: RetentionPolicy.Interest,
});

const YEAR_NS = 365 * 24 * 60 * 60 * 1_000_000_000;

// QUEUE. The duplicate window covers event redelivery: an issue alert
// published before its ingestion transaction failed is republished with the
// same message id when the event is retried, and NATS drops the copy.
await ensureStream({
  name: "QUEUE",
  subjects: [
    TOPICS.NOTIFY,
    TOPICS.APP_PURGE,
    TOPICS.APP_DELETE,
    TOPICS.PROJECT_DELETE,
    TOPICS.PROJECT_DUPLICATE,
  ],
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

// LIVE: what the browser's live views read, per app, as JSON lines: the
// issue tracker's batches on `benemetrics.live.issues.<appId>` and the
// ingested events (as the event routes return them) on
// `benemetrics.live.events.<appId>`. A reader that reconnects resumes from
// the last line it saw, so it is kept 5 minutes; past the byte cap the
// oldest messages go, since live views are best effort.
await ensureStream({
  name: "LIVE",
  subjects: [`${TOPICS.LIVE}.*.*`],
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
 * again.
 */
export async function* live(subject: string, since = new Date().toISOString()) {
  const messages = await (
    await natsStream.consumers.get("LIVE", {
      filter_subjects: subject,
      deliver_policy: DeliverPolicy.StartTime,
      opt_start_time: since,
    })
  ).consume();
  setTimeout(() => messages.stop(), 300_000);
  yield new TextEncoder().encode(`${JSON.stringify({ receivedAt: since })}\n`);
  for await (const message of messages) yield message.data;
}

// Durable consumers for backend consumers (consumer.ts). JetStream validates
// that stream and consumer names do not contain dots, so these names are
// dot-free. Idempotent: re-running against existing consumers is a no-op.
const consumerConfigs = [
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
  // No max_deliver: an app delete is retried until it succeeds.
  {
    stream: STREAMS.QUEUE,
    name: STREAM_CONSUMERS.appDeletes,
    subject: TOPICS.APP_DELETE,
  },
  // No max_deliver: a project delete is retried until it succeeds.
  {
    stream: STREAMS.QUEUE,
    name: STREAM_CONSUMERS.projectDeletes,
    subject: TOPICS.PROJECT_DELETE,
  },
  // No max_deliver: a project's app copy is retried until it succeeds.
  {
    stream: STREAMS.QUEUE,
    name: STREAM_CONSUMERS.projectDuplicates,
    subject: TOPICS.PROJECT_DUPLICATE,
  },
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
