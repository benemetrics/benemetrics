import { applyIngestedEvent } from "./issues/tracking";
import type { IssueDigest } from "./domain/issue-digest";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { closeNats, natsStream, STREAMS, TOPICS } from "./nats";
import { STREAM_CONSUMERS } from "./stream-consumers";
import type { BenemetricsEventMessage } from "./protocol/events";
import { notifiers } from "./alert-channels";
import type { NotificationDelivery } from "./protocol/notifications";
import type { ConsumerMessages, JsMsg } from "@nats-io/jetstream";

// Each job takes a message and acks or naks it. They are exported so unit
// tests run them on a stub message; `startConsumers` runs them on the
// durable consumers.

// Notification delivery retry schedule: 30s, 1m, 2m, 5m, 5m; the last value
// repeats if max_deliver is raised.
const NOTIFICATION_RETRY_MS = [30_000, 60_000, 120_000, 300_000, 300_000];

/** Ingested events: their issues and issue alerts. */
export async function handleEvents(message: JsMsg): Promise<void> {
  try {
    for (const line of message
      .string()
      .split("\n")
      .filter((line) => line.trim().length > 0)) {
      const event = JSON.parse(line) as BenemetricsEventMessage;
      // Issues/alerts are one-shot and race-safe, so retries never duplicate them.
      await applyIngestedEvent(
        event.appId,
        event.issueEvents
          ? (JSON.parse(event.issueEvents) as IssueDigest[])
          : [],
        event.receivedAt,
        event.projectId,
      );
    }
    message.ack();
  } catch (err) {
    console.error(
      "[consumer] Failed to apply event side effects:",
      err instanceof Error ? err.message : err,
    );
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
  let delivery: NotificationDelivery;
  try {
    delivery = message.json() as NotificationDelivery;
  } catch (err) {
    // A malformed message can never parse: drop it instead of
    // redelivering forever and blocking the queue behind it.
    console.error(
      "[NOTIFICATION] Dropping unparsable message:",
      err instanceof Error ? err.message : err,
    );
    message.ack();
    return;
  }
  try {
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
  } catch (err) {
    console.error(
      "[NOTIFICATION] Delivery failed:",
      err instanceof Error ? err.message : err,
    );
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
const subscriptions: ConsumerMessages[] = [];

/** Runs each job on its durable consumer, one message at a time. */
export function startConsumers(): void {
  for (const [stream, name, handle] of [
    [STREAMS.CONSUMERS, STREAM_CONSUMERS.events, handleEvents],
    [STREAMS.QUEUE, STREAM_CONSUMERS.notifications, handleNotification],
  ] as const)
    void (async () => {
      // The durable may be recreated (a deployment restart, the test harness
      // resetting the suite's consumers): retry instead of dying.
      for (;;) {
        if (stopped) return;
        try {
          const messages = await (
            await natsStream.consumers.get(stream, name)
          ).consume();
          subscriptions.push(messages);
          if (stopped) return void (await messages.close());
          for await (const message of messages) await handle(message);
          return;
        } catch (err) {
          console.error(
            `[consumer] ${name} unavailable, retrying:`,
            err instanceof Error ? err.message : err,
          );
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    })();
}

export async function stopConsumers(): Promise<void> {
  stopped = true;
  for (const messages of subscriptions.splice(0)) {
    try {
      await messages.close();
    } catch {}
  }
  try {
    // Closing the connection also cancels the pull requests still in flight,
    // so the next file's consumer is the only receiver.
    await closeNats();
  } catch {}
}
