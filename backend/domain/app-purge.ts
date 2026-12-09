import { natsStream, TOPICS } from "../nats";
import type { AppPurge } from "../protocol/app-purge";

export const queueAppPurge = (projectId: string, appId?: string) =>
  natsStream.publish(
    TOPICS.APP_PURGE,
    JSON.stringify({
      projectId,
      appId,
      purgeAfter: new Date(
        Date.now() + Number(process.env.APP_PURGE_DELAY_MS ?? 3_600_000),
      ).toISOString(),
    } satisfies AppPurge),
    { msgID: appId ? `app-purge:${appId}` : `project-purge:${projectId}` },
  );
