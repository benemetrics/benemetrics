import { natsStream, TOPICS } from "../nats";
import type { AppPurge } from "../protocol/app-purge";

// Queued before the app row is deleted: deleting the row stops ingest at
// once, and the delay lets events already in flight land before the consumer
// deletes them. The consumer skips the purge if the app still exists, so a
// failed delete purges nothing; for the same reason the delay must outlast
// the delete itself. The message id dedupes a repeated delete.
export async function queueAppPurge(
  projectId: string,
  appId: string,
): Promise<void> {
  await natsStream.publish(
    TOPICS.APP_PURGE,
    JSON.stringify({
      projectId,
      appId,
      purgeAfter: new Date(
        Date.now() + Number(process.env.APP_PURGE_DELAY_MS ?? 3_600_000),
      ).toISOString(),
    } satisfies AppPurge),
    { msgID: `app-purge:${appId}` },
  );
}
