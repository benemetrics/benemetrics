import { natsStream, TOPICS } from "../nats";
import type { AppDelete } from "../protocol/app-delete";

/**
 * Queues an app's delete job, which deletes the app's row (if still there)
 * and its issues a page at a time, then, with `purge`, queues its purge. A
 * repeat within the duplicate window is dropped by its message id.
 */
export const queueAppDelete = (job: AppDelete) =>
  natsStream.publish(TOPICS.APP_DELETE, JSON.stringify(job), {
    msgID: `app-delete:${job.appId}:${job.purge}`,
  });
