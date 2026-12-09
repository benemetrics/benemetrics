import { applyIngestedEvent } from "./issues/tracking";
import type { IssueDigest } from "./domain/issue-digest";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { closeNats, natsStream, STREAMS } from "./nats";
import { STREAM_CONSUMERS } from "./stream-consumers";
import type { BenemetricsEventMessage } from "./protocol/events";
import { notifiers } from "./alert-channels";
import type { NotificationDelivery } from "./protocol/notifications";
import type { ConsumerMessages } from "@nats-io/jetstream";
import type { AppPurge } from "./protocol/app-purge";
import type { AppDelete } from "./protocol/app-delete";
import type { ProjectDelete } from "./protocol/project-delete";
import type { ProjectDuplicate } from "./protocol/project-duplicate";
import { appDAO } from "db/dao/apps";
import { projectDAO } from "db/dao/projects";
import { queueAppPurge } from "./domain/app-purge";
import { queueAppDelete } from "./domain/app-delete";
import { forgetApps } from "./auth";
import { retentionDAO } from "clickhouse";
import { purgeReplays } from "./domain/ingest";
import { deleteObjects } from "./object-store";
import { sourceMapDAO } from "db/dao/source-maps";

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
let appDeletesMessages: ConsumerMessages | null = null;
let projectDeletesMessages: ConsumerMessages | null = null;
let projectDuplicatesMessages: ConsumerMessages | null = null;

export async function stopConsumers(): Promise<void> {
  stopped = true;
  for (const messages of [
    eventsMessages,
    notificationsMessages,
    appPurgesMessages,
    appDeletesMessages,
    projectDeletesMessages,
    projectDuplicatesMessages,
  ]) {
    try {
      await messages?.close();
    } catch {}
  }
  eventsMessages = null;
  notificationsMessages = null;
  appPurgesMessages = null;
  appDeletesMessages = null;
  projectDeletesMessages = null;
  projectDuplicatesMessages = null;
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

// Deleted apps' or projects' stored data, purged once the queued job is due. A job not yet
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
      // A project's delete job runs to the end, so its data always goes.
      if (!job.appId) {
        await retentionDAO.purgeProject(job.projectId);
        await purgeReplays(job.projectId);
        // The app delete failed after the job was queued: keep its data.
      } else if (!(await appDAO.findById(job.appId))) {
        await retentionDAO.purgeApp(job.projectId, job.appId);
        await purgeReplays(job.projectId, job.appId);
      }
      message.ack();
    } catch (err) {
      console.error(
        `[app-purge] Purge of ${job.appId ? `app ${job.appId}` : `project ${job.projectId}`} failed:`,
        err instanceof Error ? err.message : err,
      );
      message.nak(60_000);
    }
  }
})();

// Deleted apps. The route (or the project delete job) queued this job, then
// deleted the app's row. The job deletes the row too, in case that delete
// failed, then the app's issues and source maps a page at a time, then, with `purge`, queues
// the app's purge. The message carries the app's id, so a redelivery
// resumes wherever a failure stopped.
(async () => {
  const sub = await subscribe(STREAMS.QUEUE, STREAM_CONSUMERS.appDeletes);
  if (!sub) return;
  appDeletesMessages = sub;
  if (stopped) {
    await sub.close();
    return;
  }
  for await (const message of sub) {
    let job: AppDelete;
    try {
      job = message.json() as AppDelete;
    } catch {
      console.error("[app-delete] Dropping unparsable message");
      message.ack();
      continue;
    }
    try {
      await forgetApps(await appDAO.delete(job.appId));
      // An app with many issues or source maps takes many pages: keep the
      // message ours.
      while ((await appDAO.deleteIssues(job.appId)).length > 0)
        message.working();
      while ((await sourceMapDAO.deleteByApp(job.appId)).length > 0)
        message.working();
      // The bodies after the rows, so a symbolication that found a row finds
      // its body or nothing. Its upload chunks expire within a day.
      await deleteObjects(`sourcemaps/${job.appId}/`);
      if (job.purge) await queueAppPurge(job.projectId, job.appId);
      message.ack();
    } catch (err) {
      console.error(
        `[app-delete] Delete of app ${job.appId} failed:`,
        err instanceof Error ? err.message : err,
      );
      message.nak(5_000);
    }
  }
})();

// Deleted projects. The route deleted the project and queued this job, in
// one transaction, for the apps it left behind. With `purge`, it first queues the project's
// purge, which keys on the project, not its apps: a purge asked after
// another delete already took the apps still runs. Then it takes the apps
// one at a time, as much cascades from each: it queues the app's delete job
// (its issues and source maps), then deletes the app's row and forgets its keys. Queued
// first, so a crash between the two leaves the app to the next delivery,
// whose repeat publish the duplicate window drops.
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
      // Queued inside the route's transaction: this waits for its commit,
      // and a project still there is a delete rolled back, so nothing to do.
      if (await projectDAO.exists(job.projectId)) {
        message.ack();
        continue;
      }
      if (job.purge) await queueAppPurge(job.projectId);
      for (;;) {
        const [app] = await appDAO.listByProject(job.projectId, { limit: 1 });
        if (!app) break;
        await queueAppDelete({
          projectId: job.projectId,
          appId: app.id,
          purge: false,
        });
        await forgetApps(await appDAO.delete(app.id));
        // A large project takes many apps: keep the message ours.
        message.working();
      }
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

// Duplicated projects. The route created the copy and queued this job, which
// copies the source's apps a page at a time (projectDAO.copyApps) until none
// is left or the copy is deleted. A redelivery starts over: the pages
// already copied insert nothing (each copy's id is fixed by its source's).
(async () => {
  const sub = await subscribe(
    STREAMS.QUEUE,
    STREAM_CONSUMERS.projectDuplicates,
  );
  if (!sub) return;
  projectDuplicatesMessages = sub;
  if (stopped) {
    await sub.close();
    return;
  }
  for await (const message of sub) {
    let job: ProjectDuplicate;
    try {
      job = message.json() as ProjectDuplicate;
    } catch {
      console.error("[project-duplicate] Dropping unparsable message");
      message.ack();
      continue;
    }
    try {
      let after: string | undefined;
      while (
        (after = await projectDAO.copyApps(job.sourceId, job.projectId, after))
      )
        // A large project takes many pages: keep the message ours.
        message.working();
      message.ack();
    } catch (err) {
      console.error(
        `[project-duplicate] Copy of project ${job.sourceId} failed:`,
        err instanceof Error ? err.message : err,
      );
      message.nak(5_000);
    }
  }
})();
