import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { deleteObjects, objectStore } from "../object-store";
import { observability } from "../observability";
import { isErrorEvent, isReplayEvent, type ParsedItem } from "./envelope";

const UPLOAD_TIMEOUT_MS = 5000;
const gzipAsync = promisify(gzip);

function sanitizeKeyPart(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128) || "_";
}

const appReplayPrefix = (projectId: string, appId: string) =>
  `replays/${sanitizeKeyPart(projectId)}/${sanitizeKeyPart(appId)}/`;

export function replayObjectPrefix(
  projectId: string,
  appId: string,
  replayId: string,
): string {
  return `${appReplayPrefix(projectId, appId)}${sanitizeKeyPart(replayId)}/`;
}

/** Deletes the stored replays of an app, or of the whole project. */
export const purgeReplays = (projectId: string, appId?: string) =>
  deleteObjects(
    appId
      ? appReplayPrefix(projectId, appId)
      : `replays/${sanitizeKeyPart(projectId)}/`,
  );

function replayKeyFor(items: ParsedItem[], fallback: string): string {
  const replayId =
    items.filter(isReplayEvent).map(({ payload }) => payload.replay_id).find(Boolean) ??
    items
      .filter(isErrorEvent)
      .map(({ payload }) => payload.contexts?.replay?.replay_id)
      .find(Boolean);
  return sanitizeKeyPart(replayId ?? fallback);
}

function segmentStartMs(payload: unknown): number {
  const earliest = (Array.isArray(payload) ? payload : []).reduce(
    (min, event) =>
      Number.isFinite(event?.timestamp) ? Math.min(min, event.timestamp) : min,
    Infinity,
  );
  return Number.isFinite(earliest) ? earliest : Date.now();
}

async function putObjectBounded(key: string, body: string): Promise<void> {
  const store = objectStore();
  const write = store.write(key, await gzipAsync(body), {
    type: "application/json",
    contentEncoding: "gzip",
  });
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(
    timeout.reject,
    UPLOAD_TIMEOUT_MS,
    new Error(`upload timed out after ${UPLOAD_TIMEOUT_MS}ms`),
  );
  try {
    await Promise.race([write, timeout.promise]);
  } catch (err) {
    void write.then(() => store.delete(key)).catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function offloadReplayItems(
  items: ParsedItem[],
  context: { projectId: string; appId: string; messageId: string },
): Promise<ParsedItem[]> {
  const messageId = sanitizeKeyPart(context.messageId);
  const prefix = replayObjectPrefix(
    context.projectId,
    context.appId,
    replayKeyFor(items, messageId),
  );
  const offloaded = await Promise.all(
    items.map(async (item, index): Promise<ParsedItem | undefined> => {
      if (item.header.type !== "replay_recording") return item;
      const key = `${prefix}${String(segmentStartMs(item.payload)).padStart(16, "0")}-${messageId}-${index}.json`;
      try {
        await putObjectBounded(key, JSON.stringify(item.payload));
        return { header: item.header, payload: { key } };
      } catch (err) {
        console.error(
          `[storage] Dropping "${key}" after write failure:`,
          err instanceof Error ? err.message : String(err),
        );
        observability.report(err);
      }
    }),
  );
  return offloaded.filter((item) => item !== undefined);
}
