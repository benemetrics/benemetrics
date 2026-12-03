import {
  encodeAuthorizationResponse,
  encodeUser,
} from "node_modules/@nats-io/jwt/lib/jwt";
import { applyIngestedEvent } from "./issues/tracking";
import { foreignKeyViolationConstraint } from "db/pg-errors";
import type { IssueDigest } from "./domain/issue-digest";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { closeNats, nats, natsStream, STREAMS } from "./nats";
import { STREAM_CONSUMERS } from "./stream-consumers";
import type { BenemetricsEventMessage } from "./protocol/events";
import { env } from "bun";
import { notifiers } from "./alert-channels";
import { verifyWithIdP } from "./auth";
import { accessDAO } from "db/dao/permissions/access";
import type { NotificationDelivery } from "./protocol/notifications";
import type { ConsumerMessages } from "@nats-io/jetstream";
import type { AppPurge } from "./protocol/app-purge";
import { appDAO } from "db/dao/apps";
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
let authSubscription: { unsubscribe(): void } | null = null;

export async function stopConsumers(): Promise<void> {
  stopped = true;
  authSubscription?.unsubscribe();
  authSubscription = null;
  for (const messages of [
    eventsMessages,
    notificationsMessages,
    appPurgesMessages,
  ]) {
    try {
      await messages?.close();
    } catch {}
  }
  eventsMessages = null;
  notificationsMessages = null;
  appPurgesMessages = null;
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

interface AuthorizationRequest {
  serverId: string;
  userNkey: string;
  authToken: string;
}

function decode(
  msg: { data: unknown } & Record<string, unknown>,
): AuthorizationRequest {
  const text = (
    Buffer.isBuffer(msg.data) ? msg.data : (msg.data as Uint8Array)
  ).toString("utf8");
  const parts = text.split(".");
  if (parts.length === 3) {
    const nats =
      (
        JSON.parse(
          Buffer.from(parts[1] as string, "base64url").toString("utf8"),
        ) as { nats?: any }
      ).nats ?? {};
    if (nats.type !== "authorization_request") {
      throw "authorization request without nats claims";
    }
    return {
      serverId: nats.server_id?.id ?? nats.server_id,
      userNkey: nats.user_nkey,
      authToken: nats.connect_opts?.auth_token ?? nats.auth_token,
    };
  }
  const json = JSON.parse(text) as {
    server_id: string;
    nats: { user_nkey: string; auth_token: string };
  };
  return {
    serverId: json.server_id,
    userNkey: json.nats.user_nkey,
    authToken: json.nats.auth_token,
  };
}

(async () => {
  if (!env.NATS_AUTH_KEY_SEED) throw "SET NATS AUTH KEY SEED";
  const subscription = nats.subscribe("$SYS.REQ.USER.AUTH", {
    queue: "auth-callout",
  });
  authSubscription = subscription;
  for await (const msg of subscription) {
    try {
      const request = decode(msg as never);
      if (!request?.authToken) continue;
      const user = await verifyWithIdP(request.authToken);
      if (!user) continue;
      const projectIds = user.isAdmin
        ? ["*"]
        : Object.keys((await accessDAO.read(user.id, [...user.groups])) ?? {});

      msg.respond(
        await encodeAuthorizationResponse(
          request.userNkey,
          request.serverId,
          env.NATS_AUTH_KEY_SEED!,
          {
            jwt: await encodeUser(
              "live-feed",
              request.userNkey,
              env.NATS_AUTH_KEY_SEED!,
              {
                sub: {
                  allow: projectIds.flatMap((pId) => [
                    `benemetrics.events.${pId}.*`,
                    `benemetrics.issues.${pId}.*`,
                    `benemetrics.metrics.${pId}.*`,
                  ]),
                },
                pub: { allow: [] },
                subs: -1,
                data: -1,
                payload: -1,
              },
              { aud: "$G", exp: Math.floor(Date.now() / 1000) + 300 },
            ),
          },
          {},
        ),
      );
    } catch (error) {
      console.error(
        "[auth-callout] Failed to answer an authorization request:",
        error instanceof Error ? error.message : error,
      );
    }
  }
})();
