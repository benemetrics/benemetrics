import { appDAO } from "db/dao/apps";
import { status } from "elysia";
import { extractSentryKey } from "../auth";
import { sentryKey } from "./route-schemas";
import { events, metrics, nats, TOPICS } from "../nats";
import { extractMetricSamples } from "./metrics-samples";
import type { BenemetricsEventMessage } from "../protocol/events";
import type { ItemHeader } from "../protocol/item-header";
import {
  extractEventId,
  extractRelease,
  parseStoredEnvelope,
  type ParsedEnvelope,
  type ParsedItem,
} from "./envelope";
import { extractIssueDigests } from "./issue-digest";
import { symbolicateFrames } from "../source-maps";
import { S3Client } from "bun";

function measurementsOfSpan(
  span: Record<string, any>,
): Record<string, { value: number }> {
  const values: Record<string, { value: number }> = {};
  for (const [key, attr] of Object.entries(span.attributes ?? {})) {
    if (!key.startsWith("sentry.measurement.")) continue;
    const value =
      typeof attr === "object" && attr !== null ? (attr as any).value : attr;
    if (value !== undefined)
      values[key.replace("sentry.measurement.", "")] = { value };
  }
  for (const [key, value] of Object.entries(span.measurements ?? {})) {
    if (typeof value === "number") values[key] = { value };
  }
  return values;
}

export function convertSpanToTransaction(
  itemHeader: ItemHeader,
  payload: unknown,
): ParsedItem {
  const p = payload as Record<string, any> | null;
  if (p?.version !== 2 || !Array.isArray(p.items))
    return { header: itemHeader, payload };
  const spans: Record<string, any>[] = p.items.filter(
    (span: unknown) => span !== null && typeof span === "object",
  );
  const segment = spans.find((span: any) => span.is_segment) ?? spans[0];
  if (!segment) return { header: itemHeader, payload };
  const op = segment.attributes?.["sentry.op"]?.value || segment.op;
  const transaction: Record<string, any> = {
    transaction:
      segment.name ||
      segment.attributes?.["sentry.segment.name"]?.value ||
      "unknown",
    event_id: segment.span_id || crypto.randomUUID(),
    trace_id: segment.trace_id,
    span_id: segment.span_id,
    start_timestamp: segment.start_timestamp,
    timestamp: segment.end_timestamp,
    op,
    status: segment.status,
  };
  const measurements = measurementsOfSpan(segment);
  if (Object.keys(measurements).length > 0)
    transaction.measurements = measurements;
  const children = spans.filter((span: any) => !span.is_segment);
  if (children.length > 0) {
    transaction.spans = children.map((span: any) => ({
      span_id: span.span_id,
      parent_span_id: span.parent_span_id,
      name: span.name,
      op: span.attributes?.["sentry.op"]?.value || span.op,
      start_timestamp: span.start_timestamp,
      timestamp: span.end_timestamp,
      status: span.status,
    }));
  }
  transaction.contexts = {
    trace: {
      trace_id: segment.trace_id,
      span_id: segment.span_id,
      op,
      status: segment.status,
      ...(segment.parent_span_id
        ? { parent_span_id: segment.parent_span_id }
        : {}),
    },
  };
  if (segment.start_timestamp && segment.end_timestamp) {
    transaction.duration = segment.end_timestamp - segment.start_timestamp;
  }
  return {
    header: { ...itemHeader, type: "transaction" as const },
    payload: transaction,
  };
}

// The DSN public key alone identifies the app. The DSN path segment exists
// only because Sentry SDKs require an integer project id there; it is ignored.
export async function resolveAuthorizedApp(request: Request) {
  const key = extractSentryKey(request);
  const app =
    key && sentryKey.allows(key)
      ? await appDAO.findByPublicKey(key)
      : undefined;
  if (!app) throw status(401, { error: "Unauthorized - Invalid DSN" });
  return app;
}

export async function dispatchIngestedEvent(
  app: { projectId: string; id: string },
  message: BenemetricsEventMessage,
): Promise<void> {
  events.push(`${TOPICS.EVENTS}.${app.projectId}.${app.id}`, message);
  const samples = extractMetricSamples({
    projectId: app.projectId,
    appId: app.id,
    eventId: message.id,
    items: parseStoredEnvelope(message)?.items ?? [],
    receivedAt: message.receivedAt,
  });
  metrics.push(TOPICS.METRICS, samples);
  // An empty, project/app-scoped ping for the browser live feed: the page
  // only refetches, and the samples' tag values must not reach browsers. The
  // global subject is still what the ClickHouse engine consumes. Session
  // counts change no live view, so they alone do not ping.
  if (samples.some((sample) => !sample.metric.startsWith("session_"))) {
    void nats.publish(`${TOPICS.METRICS}.${app.projectId}.${app.id}`);
  }
}

// A per-operation client: Bun's global `s3` singleton stops working in a
// process after a server starts listening (the test suite starts a listener
// per file), while a client created for the call keeps working.
export function objectStore(): S3Client {
  return new S3Client({
    bucket: process.env.S3_BUCKET ?? "benemetrics-replays",
    endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9100",
    accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "rustfsadmin",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "rustfsadmin",
    region: process.env.S3_REGION ?? "us-east-1",
  });
}

const UPLOAD_TIMEOUT_MS = 5000;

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

/** Deletes every replay segment the app has stored. */
export async function purgeAppReplays(
  projectId: string,
  appId: string,
): Promise<void> {
  const store = objectStore();
  const prefix = appReplayPrefix(projectId, appId);
  // Each pass deletes the page it listed, so the next list starts over.
  for (;;) {
    const page = await store.list({ prefix, maxKeys: 1000 });
    const keys = (page.contents ?? []).map((entry) => entry.key);
    if (keys.length === 0) return;
    await Promise.all(keys.map((key) => store.delete(key)));
  }
}

function replayIdOf(payload: unknown): string | null {
  const replayId = (payload as Record<string, unknown> | null)?.replay_id;
  return typeof replayId === "string" && replayId.length > 0 ? replayId : null;
}

function replayKeyFor(items: ParsedItem[], fallback: string): string {
  for (const item of items.filter(
    (item) => item.header.type === "replay_event",
  )) {
    const replayId = replayIdOf(item.payload);
    if (replayId) return sanitizeKeyPart(replayId);
  }
  for (const item of items) {
    if (item.header.type !== "event") continue;
    const replayId = replayIdOf(
      (
        (item.payload as Record<string, unknown> | null)?.contexts as
          Record<string, unknown> | null | undefined
      )?.replay,
    );
    if (replayId) return sanitizeKeyPart(replayId);
  }
  return sanitizeKeyPart(fallback);
}

function segmentStartMs(payload: unknown): number {
  if (!Array.isArray(payload)) return Date.now();
  let earliest: number | null = null;
  for (const event of payload) {
    const timestamp = (event as Record<string, unknown> | null)?.timestamp;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) continue;
    if (earliest === null || timestamp < earliest) earliest = timestamp;
  }
  return earliest ?? Date.now();
}

async function putObjectBounded(key: string, body: string): Promise<void> {
  const store = objectStore();
  const write = store.write(key, body, { type: "application/json" });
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

async function offloadReplayItems(
  items: ParsedItem[],
  context: { projectId: string; appId: string; messageId: string },
): Promise<ParsedItem[]> {
  const messageId = sanitizeKeyPart(context.messageId);
  const prefix = replayObjectPrefix(
    context.projectId,
    context.appId,
    replayKeyFor(items, messageId),
  );
  return Promise.all(
    items.map(async (item, index): Promise<ParsedItem> => {
      if (item.header.type !== "replay_recording") return item;
      const key = `${prefix}${String(segmentStartMs(item.payload)).padStart(16, "0")}-${messageId}-${index}.json`;
      try {
        await putObjectBounded(key, JSON.stringify(item.payload));
        return { header: item.header, payload: { key } };
      } catch (err) {
        console.error(
          `[storage] Keeping "${key}" inline after write failure:`,
          err instanceof Error ? err.message : String(err),
        );
        return item;
      }
    }),
  );
}

export async function ingest(
  app: { projectId: string; id: string },
  parsed: ParsedEnvelope,
  type: BenemetricsEventMessage["type"],
): Promise<{ id: string }> {
  const items = parsed.items.map((item: ParsedItem): ParsedItem =>
    item.header.type === "span"
      ? convertSpanToTransaction(item.header, item.payload)
      : item,
  );
  // Before the digests: grouping uses the original frame positions.
  for (const item of items) {
    if (item.header.type !== "event") continue;
    if (!item.payload || typeof item.payload !== "object") continue;
    await symbolicateFrames(
      app.id,
      item.payload as Record<string, unknown>,
    ).catch((e) => console.error("[source-maps] symbolication failed:", e));
  }
  const eventId = extractEventId({ header: parsed.header, items });
  await dispatchIngestedEvent(app, {
    id: eventId,
    projectId: app.projectId,
    appId: app.id,
    envelopeHeader: JSON.stringify(parsed.header),
    envelopeItems: JSON.stringify(
      await offloadReplayItems(items, {
        projectId: app.projectId,
        appId: app.id,
        messageId: eventId,
      }),
    ),
    // A log line is an issue only from warning up: info and debug lines are
    // routine output, and grouped by their text each would open an issue.
    // SDK events keep Sentry's behavior, where any level is an issue.
    issueEvents: JSON.stringify(
      extractIssueDigests(items).filter(
        (digest) =>
          type !== "log" ||
          ["warning", "error", "fatal"].includes(digest.level),
      ),
    ),
    release: extractRelease({ items }) ?? "",
    receivedAt: new Date().toISOString(),
    type,
  });
  return { id: eventId };
}
