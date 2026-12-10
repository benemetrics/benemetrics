import { events, metrics, nats, TOPICS } from "../nats";
import { derivedCounters, extractMetricSamples } from "./metrics-samples";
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

interface SpanV2 {
  span_id?: string;
  parent_span_id?: string;
  trace_id?: string;
  name?: string;
  op?: string;
  status?: string;
  start_timestamp?: number;
  end_timestamp?: number;
  is_segment?: boolean;
  attributes?: Record<string, unknown>;
  measurements?: Record<string, unknown>;
}

const attributeValue = (attr: unknown) =>
  typeof attr === "object" && attr !== null
    ? (attr as { value?: unknown }).value
    : attr;

const attribute = (span: SpanV2, key: string) =>
  attributeValue(span.attributes?.[key]);

function measurementsOfSpan(span: SpanV2): Record<string, { value: unknown }> {
  return Object.fromEntries([
    ...Object.entries(span.attributes ?? {}).flatMap(([key, attr]) => {
      const value = attributeValue(attr);
      return key.startsWith("sentry.measurement.") && value !== undefined
        ? [[key.slice("sentry.measurement.".length), { value }]]
        : [];
    }),
    ...Object.entries(span.measurements ?? {})
      .filter(([, value]) => typeof value === "number")
      .map(([key, value]) => [key, { value }]),
  ]);
}

const spanOp = (span: SpanV2) => attribute(span, "sentry.op") || span.op;

export function convertSpanToTransaction(
  itemHeader: ItemHeader,
  payload: unknown,
): ParsedItem {
  const p = payload as { version?: unknown; items?: unknown } | null;
  if (p?.version !== 2 || !Array.isArray(p.items))
    return { header: itemHeader, payload };
  const spans = p.items.filter(
    (span): span is SpanV2 => span !== null && typeof span === "object",
  );
  const segment = spans.find((span) => span.is_segment) ?? spans[0];
  if (!segment) return { header: itemHeader, payload };
  const op = spanOp(segment);
  const measurements = measurementsOfSpan(segment);
  const children = spans.filter((span) => !span.is_segment);
  return {
    header: { ...itemHeader, type: "transaction" },
    payload: {
      transaction:
        segment.name || attribute(segment, "sentry.segment.name") || "unknown",
      event_id: segment.span_id || crypto.randomUUID(),
      trace_id: segment.trace_id,
      span_id: segment.span_id,
      start_timestamp: segment.start_timestamp,
      timestamp: segment.end_timestamp,
      op,
      status: segment.status,
      ...(Object.keys(measurements).length > 0 && { measurements }),
      ...(children.length > 0 && {
        spans: children.map((span) => ({
          span_id: span.span_id,
          parent_span_id: span.parent_span_id,
          name: span.name,
          op: spanOp(span),
          start_timestamp: span.start_timestamp,
          timestamp: span.end_timestamp,
          status: span.status,
        })),
      }),
      contexts: {
        trace: {
          trace_id: segment.trace_id,
          span_id: segment.span_id,
          op,
          status: segment.status,
          ...(segment.parent_span_id && {
            parent_span_id: segment.parent_span_id,
          }),
        },
      },
      ...(segment.start_timestamp &&
        segment.end_timestamp && {
          duration: segment.end_timestamp - segment.start_timestamp,
        }),
    },
  };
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
  // The performance page refetches on this; the counters derived from every
  // event and session are not on it, so they alone do not wake it.
  if (samples.some((sample) => !derivedCounters.includes(sample.metric))) {
    void nats.publish(`${TOPICS.METRICS}.${app.projectId}.${app.id}`);
  }
}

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

export async function purgeAppReplays(
  projectId: string,
  appId: string,
): Promise<void> {
  const store = objectStore();
  const prefix = appReplayPrefix(projectId, appId);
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
  const replayId =
    items
      .values()
      .filter((item) => item.header.type === "replay_event")
      .map((item) => replayIdOf(item.payload))
      .find(Boolean) ??
    items
      .values()
      .filter((item) => item.header.type === "event")
      .map((item) =>
        replayIdOf(
          (
            (item.payload as Record<string, unknown> | null)?.contexts as
              Record<string, unknown> | null | undefined
          )?.replay,
        ),
      )
      .find(Boolean);
  return sanitizeKeyPart(replayId ?? fallback);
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

export async function sdkItems(
  app: { projectId: string; id: string; platform: string },
  parsed: ParsedEnvelope,
): Promise<ParsedEnvelope> {
  if (app.platform === "service")
    return {
      header: parsed.header,
      items: parsed.items.filter(
        (item) =>
          !["replay_event", "replay_recording"].includes(item.header.type),
      ),
    };
  for (const item of parsed.items) {
    if (item.header.type !== "event") continue;
    if (!item.payload || typeof item.payload !== "object") continue;
    await symbolicateFrames(
      app.id,
      item.payload as Record<string, unknown>,
    ).catch((e) => console.error("[source-maps] symbolication failed:", e));
  }
  const eventId = extractEventId(parsed);
  return {
    header: { ...parsed.header, event_id: eventId },
    items: await offloadReplayItems(parsed.items, {
      projectId: app.projectId,
      appId: app.id,
      messageId: eventId,
    }),
  };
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
  const eventId = extractEventId({ header: parsed.header, items });
  await dispatchIngestedEvent(app, {
    id: eventId,
    projectId: app.projectId,
    appId: app.id,
    envelopeHeader: JSON.stringify(parsed.header),
    envelopeItems: JSON.stringify(items),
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
