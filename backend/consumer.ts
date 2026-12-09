import { applyIngestedEvent } from "./issues/tracking";
import { foreignKeyViolationConstraint } from "db/pg-errors";
import type { IssueDigest } from "./domain/issue-digest";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { closeNats, nats, natsStream, STREAMS } from "./nats";
import { STREAM_CONSUMERS } from "./stream-consumers";
import type { BenemetricsEventMessage } from "./protocol/events";
import { notifiers } from "./alert-channels";
import type { NotificationDelivery } from "./protocol/notifications";
import type { ConsumerMessages } from "@nats-io/jetstream";
import type { AppPurge } from "./protocol/app-purge";
import type { ProjectDelete } from "./protocol/project-delete";
import { appDAO } from "db/dao/apps";
import { projectDAO } from "db/dao/projects";
import { queueAppPurge } from "./domain/app-purge";
import { forgetApps } from "./auth";
import { retentionDAO } from "clickhouse";
import { purgeAppReplays } from "./domain/ingest";

// Notification delivery retry schedule: 30s, 1m, 2m, 5m, 5m; the last value
// repeats if max_deliver is raised.
const NOTIFICATION_RETRY_MS = [30_000, 60_000, 120_000, 300_000, 300_000];

// The durable may be recreated (a deployment restart, the test harness
// resetting the suite's consumers): retry instead of dying.
async function subscribe(
  stream: string,
  name: string,
): Promise<ConsumerMessages | null> {
  for (;;) {
    if (stopped) return null;
    try {
      return await (await natsStream.consumers.get(stream, name)).consume();
    } catch (err) {
      console.error(
        `[consumer] ${name} unavailable, retrying:`,
        err instanceof Error ? err.message : err,
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

// The test preload re-imports this module once per test file; every import
// would otherwise leave a loop attached to the same durable, so later files
// would race with stale loops writing to a closed database. `stopConsumers`
// detaches them in `afterAll`.
let stopped = false;
let eventsMessages: ConsumerMessages | null = null;
let notificationsMessages: ConsumerMessages | null = null;
let appPurgesMessages: ConsumerMessages | null = null;
let projectDeletesMessages: ConsumerMessages | null = null;

export async function stopConsumers(): Promise<void> {
  stopped = true;
  for (const messages of [
    eventsMessages,
    notificationsMessages,
    appPurgesMessages,
    projectDeletesMessages,
  ]) {
    try {
      await messages?.close();
    } catch {}
  }
  eventsMessages = null;
  notificationsMessages = null;
  appPurgesMessages = null;
  projectDeletesMessages = null;
  try {
    // Closing the connection also cancels the pull requests still in flight,
    // so the next file's consumer is the only receiver.
    await closeNats();
  } catch {}
}

(async () => {
  const messages = await subscribe(STREAMS.CONSUMERS, STREAM_CONSUMERS.events);
  if (!messages) return;
  eventsMessages = messages;
  if (stopped) {
    await messages.close();
    return;
  }
  for await (const message of messages) {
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
        ).catch((err: unknown) => {
          // The app's project was deleted while the event was queued: nothing to track.
          if (!foreignKeyViolationConstraint(err)) throw err;
        });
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
})();

(async () => {
  try {
    const sub = await subscribe(STREAMS.QUEUE, STREAM_CONSUMERS.notifications);
    if (!sub) return;
    notificationsMessages = sub;
    if (stopped) {
      await sub.close();
      return;
    }
    for await (const message of sub) {
      // The JetStream batch protocol appends an empty commit marker after
      // the real messages: ack it without processing.
      if (
        message.data.length === 0 ||
        message.headers?.get("Nats-Batch-Commit") === "1"
      ) {
        message.ack();
        continue;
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
        continue;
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
          continue;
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
  } catch (err) {
    console.error(
      "[NOTIF] consumer setup failed:",
      err instanceof Error ? err.message : err,
    );
  }
})();

// Deleted apps' stored data, purged once the queued job is due. A job not yet
// due goes back with a delay; a failed purge is retried a minute later. Both
// deletes are idempotent, so a redelivery mid-purge is harmless.
(async () => {
  const sub = await subscribe(STREAMS.QUEUE, STREAM_CONSUMERS.appPurges);
  if (!sub) return;
  appPurgesMessages = sub;
  if (stopped) {
    await sub.close();
    return;
  }
  for await (const message of sub) {
    let job: AppPurge;
    try {
      job = message.json() as AppPurge;
    } catch {
      console.error("[app-purge] Dropping unparsable message");
      message.ack();
      continue;
    }
    const wait = Date.parse(job.purgeAfter) - Date.now();
    if (wait > 0) {
      message.nak(wait);
      continue;
    }
    try {
      // The app delete failed after the job was queued: keep its data.
      if (!(await appDAO.findById(job.appId))) {
        await retentionDAO.purgeApp(job.projectId, job.appId);
        await purgeAppReplays(job.projectId, job.appId);
      }
      message.ack();
    } catch (err) {
      console.error(
        `[app-purge] Purge of app ${job.appId} failed:`,
        err instanceof Error ? err.message : err,
      );
      message.nak(60_000);
    }
  }
})();

// Deleted projects. The route unlinked the project (nobody reaches it) and
// queued this job, which deletes its apps a page at a time, forgetting each
// page's cached keys and, when asked, queueing their purges in the page's
// transaction; then the project. Each page commits on its own, so a
// redelivery resumes where a failure stopped, and an app created meanwhile
// fails the project's foreign key, so the job runs again and takes it too.
(async () => {
  const sub = await subscribe(STREAMS.QUEUE, STREAM_CONSUMERS.projectDeletes);
  if (!sub) return;
  projectDeletesMessages = sub;
  if (stopped) {
    await sub.close();
    return;
  }
  for await (const message of sub) {
    let job: ProjectDelete;
    try {
      job = message.json() as ProjectDelete;
    } catch {
      console.error("[project-delete] Dropping unparsable message");
      message.ack();
      continue;
    }
    try {
      for (;;) {
        const gone = await projectDAO.deleteApps(
          job.projectId,
          (gone) =>
            job.purge &&
            Promise.all(
              gone.map((app) => queueAppPurge(job.projectId, app.id)),
            ),
        );
        if (gone.length === 0) break;
        await forgetApps(gone);
        // A large project takes many pages: keep the message ours.
        message.working();
      }
      await projectDAO.delete(job.projectId);
      message.ack();
    } catch (err) {
      console.error(
        `[project-delete] Delete of project ${job.projectId} failed:`,
        err instanceof Error ? err.message : err,
      );
      message.nak(5_000);
    }
  }
})();
