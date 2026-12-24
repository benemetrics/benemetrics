import { applyIngestedEvent } from "./issues/tracking";
import type { IssueDigest } from "./domain/issue-digest";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { closeNats, nats, natsStream, STREAMS } from "./nats";
import { STREAM_CONSUMERS } from "./stream-consumers";
import type { BenemetricsEventMessage } from "./protocol/events";
import { notifiers } from "./alert-channels";
import type { NotificationDelivery } from "./protocol/notifications";
import type { ConsumerMessages, JsMsg } from "@nats-io/jetstream";
import { observability } from "./observability";

// Each job takes a message and acks or naks it. They are exported so unit
// tests run them on a stub message; `startConsumers` runs them on the
// durable consumers.

// Notification delivery retry schedule: 30s, 1m, 2m, 5m, 5m; the last value
// repeats if max_deliver is raised.
const NOTIFICATION_RETRY_MS = [30_000, 60_000, 120_000, 300_000, 300_000];

/** Ingested events: their issues and issue alerts, one batch per app in the message. */
export async function handleEvents(message: JsMsg): Promise<void> {
  let unparsable = false;
  const apps = new Map<string, { projectId: string; digests: IssueDigest[]; receivedAt: string }>();
  try {
    for (const line of message
      .string()
      .split("\n")
      .filter((line) => line.trim().length > 0)) {
      try {
        const event = JSON.parse(line) as BenemetricsEventMessage;
        const digests = event.issueEvents
          ? (JSON.parse(event.issueEvents) as IssueDigest[])
          : [];
        const batch = apps.get(event.appId) ?? { projectId: event.projectId, digests: [], receivedAt: event.receivedAt };
        batch.digests.push(...digests);
        if (event.receivedAt > batch.receivedAt) batch.receivedAt = event.receivedAt;
        apps.set(event.appId, batch);
      } catch {
        console.error("[consumer] Unparsable event, its message stays unacked");
        unparsable = true;
      }
    }
    // Issues/alerts are one-shot and race-safe, so retries never duplicate them.
    await Promise.all(
      [...apps].map(([appId, { projectId, digests, receivedAt }]) =>
        applyIngestedEvent(appId, digests, receivedAt, projectId),
      ),
    );
    if (!unparsable) message.ack();
  } catch (err) {
    console.error(
      "[consumer] Failed to apply event side effects:",
      err instanceof Error ? err.message : err,
    );
    observability.report(err);
    // Not acknowledged: the message is redelivered.
  }
}

/** A notification, delivered through its channel. */
export async function handleNotification(message: JsMsg): Promise<void> {
  // The JetStream batch protocol appends an empty commit marker after
  // the real messages: ack it without processing.
  if (
    message.data.length === 0 ||
    message.headers?.get("Nats-Batch-Commit") === "1"
  ) {
    message.ack();
    return;
  }
  let delivery: NotificationDelivery | undefined;
  try {
    delivery = message.json() as NotificationDelivery;
    const { channel, notification } = delivery;
    // The message carries the channel identity only: resolve the config
    // now, so a rotated secret applies to queued deliveries and a
    // deleted channel drops instead of redelivering forever.
    const full = await alertChannelDAO.findById(channel.id);
    if (!full) {
      console.error(
        `[NOTIFICATION] Dropping delivery for unknown channel ${channel.id}`,
      );
      message.ack();
      return;
    }
    await notifiers[full.type](notification, full.config);
    message.ack();
  } catch {
    console.error(`[NOTIFICATION] Delivery failed for channel ${delivery?.channel?.id ?? "unknown"}`);
    message.nak(
      NOTIFICATION_RETRY_MS[
        Math.min(
          Math.max(0, message.info.deliveryCount - 1),
          NOTIFICATION_RETRY_MS.length - 1,
        )
      ]!,
    );
  }
}

// The test preload re-imports this module once per test file; every import
// would otherwise leave a loop attached to the same durable, so later files
// would race with stale loops writing to a closed database. `stopConsumers`
// detaches them in `afterAll`.
let stopped = false;
const subscriptions = new Set<ConsumerMessages>();
const attached = new Set<string>();

const consumerJobs = [
  [STREAMS.CONSUMERS, STREAM_CONSUMERS.events, handleEvents],
  [STREAMS.QUEUE, STREAM_CONSUMERS.notifications, handleNotification],
] as const;

/** Runs each job on its durable consumer, handling the messages as they arrive. */
export function startConsumers(): void {
  stopped = false;
  for (const [stream, name, handle] of consumerJobs)
    void (async () => {
      // The durable may be recreated (a deployment restart, the test harness
      // resetting the suite's consumers): retry instead of dying.
      for (;;) {
        if (stopped) return;
        try {
          const messages = await (
            await natsStream.consumers.get(stream, name)
          ).consume();
          subscriptions.add(messages);
          if (stopped) return void (await messages.close());
          attached.add(name);
          try {
            for await (const message of messages) void handle(message);
          } finally {
            subscriptions.delete(messages);
          }
        } catch (err) {
          console.error(
            `[consumer] ${name} unavailable, retrying:`,
            err instanceof Error ? err.message : err,
          );
        }
        attached.delete(name);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    })();
}

export function healthResponse(path: string): Response {
  const open = !nats.isClosed();
  if (path === "/livez") return new Response(null, { status: open ? 200 : 503 });
  if (path === "/readyz")
    return new Response(null, {
      status: open && attached.size === consumerJobs.length ? 200 : 503,
    });
  return new Response(null, { status: 404 });
}

export async function stopConsumers(): Promise<void> {
  stopped = true;
  attached.clear();
  for (const messages of subscriptions) {
    try {
      await messages.close();
    } catch {}
  }
  subscriptions.clear();
  try {
    // Closing the connection also cancels the pull requests still in flight,
    // so the next file's consumer is the only receiver.
    await closeNats();
  } catch {}
}
