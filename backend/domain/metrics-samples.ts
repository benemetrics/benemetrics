import {
  isEvent,
  isSession,
  isSessions,
  stringTags,
  validRelease,
  type ParsedItem,
} from "./envelope";
import type { SentrySession } from "../protocol/sentry";
import { status } from "elysia";
import type { MetricSample } from "clickhouse";
import { metrics, TOPICS } from "../nats";

// Counters derived here from events and sessions. Alerts and stats count
// their rows, so a same-named SDK measurement or pushed series would inflate
// them; those are dropped.
export const derivedCounters = [
  "event_count",
  "error_count",
  "fatal_count",
  "session_total",
  "session_crashed",
  "session_started_unique",
  "session_crashed_unique",
];

export const reservedMetrics = [...derivedCounters, "duration", "failure_rate"];

export function labelSet(labels: [string, string][]): Pick<ParsedSample, "dimension" | "tags"> {
  const sorted = labels.toSorted(([a], [b]) => (a < b ? -1 : 1));
  return {
    dimension: sorted
      .map(([key, label]) => `${key}=${JSON.stringify(label)}`)
      .join(","),
    tags: Object.fromEntries(sorted),
  };
}

export interface ParsedSample {
  metric: string;
  value: number;
  dimension: string;
  tags: Record<string, string>;
}

/** What a push may carry; the parsers read one more to tell it is over. */
export const maxSamples = 1000;

export async function pushSamples(
  target: { projectId: string; id: string },
  samples: ParsedSample[],
): Promise<void> {
  if (samples.length > maxSamples)
    throw status(413, { error: `At most ${maxSamples} metric samples per request` });
  if (samples.length === 0) return;
  const receivedAt = new Date().toISOString();
  const eventId = crypto.randomUUID();
  await metrics.push(
    TOPICS.METRICS,
    samples.map((sample): MetricSample => ({
      projectId: target.projectId,
      appId: target.id,
      eventId,
      metric: sample.metric,
      value: sample.value,
      dimension: sample.dimension,
      tags: sample.tags,
      receivedAt,
    })),
  );
}

function toFiniteNumber(value: unknown): number | null {
  const parsed =
    typeof value === "number" || (typeof value === "string" && value.trim() !== "")
      ? Number(value)
      : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

export function extractMetricSamples(input: {
  projectId: string;
  appId: string;
  eventId: string;
  items: ParsedItem[];
  receivedAt: string;
}): MetricSample[] {
  const { projectId, appId, eventId, items, receivedAt } = input;
  const samples: MetricSample[] = [];
  const add = (
    metric: string,
    value: number,
    dimension: string,
    tags: Record<string, string>,
    sampleId = eventId,
  ) => {
    if (!Number.isFinite(value)) return;
    samples.push({
      projectId,
      appId,
      eventId: sampleId,
      metric,
      value,
      dimension,
      tags,
      receivedAt,
    });
  };

  // Session counts per release. One sample per metric and release per
  // envelope: the store's dedup key would collapse repeated samples.
  const sessions = new Map<string, { total: number; crashed: number }>();
  const countSessions = (
    attrs: SentrySession["attrs"],
    total: number,
    crashed: number,
  ) => {
    const key = validRelease(attrs?.release) ?? "";
    const entry = sessions.get(key) ?? { total: 0, crashed: 0 };
    entry.total += total;
    entry.crashed += crashed;
    sessions.set(key, entry);
  };

  for (const item of items) {
    // A session counts once, on its first update (`init`); it is crashed when
    // an update reports `crashed`. `abnormal` is not a crash.
    if (isSession(item)) {
      const { sid, init, status, attrs } = item.payload;
      if (sid) {
        const release = validRelease(attrs?.release) ?? "";
        if (init) add("session_started_unique", 1, release, {}, sid);
        if (status === "crashed") add("session_crashed_unique", 1, release, {}, sid);
      } else {
        countSessions(attrs, init ? 1 : 0, status === "crashed" ? 1 : 0);
      }
      continue;
    }
    // Server-mode SDKs pre-aggregate finished sessions.
    if (isSessions(item)) {
      for (const group of item.payload.aggregates ?? []) {
        const n = (key: keyof typeof group) =>
          Math.max(0, toFiniteNumber(group[key]) ?? 0);
        countSessions(
          item.payload.attrs,
          n("exited") + n("errored") + n("abnormal") + n("crashed"),
          n("crashed"),
        );
      }
      continue;
    }
    if (!isEvent(item)) continue;
    const record = item.payload;
    const trace = record.contexts?.trace;
    const status = record.status ?? trace?.status;
    const dimension = record.transaction ?? "";
    const tags = stringTags(record.tags);

    add("event_count", 1, dimension, tags);
    let hasDurationSentinel = false;
    if (item.header.type === "event") {
      // Anything outside the known levels (including a missing level) counts
      // as an error.
      const level = record.level?.toLowerCase() ?? "";
      if (level === "fatal") add("fatal_count", 1, dimension, tags);
      else if (!["warning", "info", "debug"].includes(level))
        add("error_count", 1, dimension, tags);
    } else {
      const start = toFiniteNumber(record.start_timestamp);
      const end = toFiniteNumber(record.timestamp);
      if (start !== null && end !== null && end >= start) {
        add("duration", (end - start) * 1000, dimension, tags);
        hasDurationSentinel = true;
        // One 0/1 sample per timed transaction, so its mean is the failure
        // rate and its per-transaction count matches `duration`. Sentry
        // counts every status except ok, cancelled and unknown as a failure.
        add(
          "failure_rate",
          status == null || ["ok", "cancelled", "unknown"].includes(status) ? 0 : 1,
          dimension,
          tags,
        );
      }
    }

    const measurements =
      record.measurements ??
      trace?.measurements ??
      Object.fromEntries(
        Object.entries(trace?.data ?? {})
          .filter(([key]) => key.startsWith("sentry.measurement."))
          .map(([key, value]) => [key.replace("sentry.measurement.", ""), value]),
      );
    for (const [name, entry] of Object.entries(measurements)) {
      if (
        derivedCounters.includes(name) ||
        ((name === "duration" || name === "failure_rate") &&
          hasDurationSentinel)
      )
        continue;
      const numeric = toFiniteNumber(
        entry && typeof entry === "object"
          ? (entry as { value?: unknown }).value
          : entry,
      );
      if (numeric !== null) add(name, numeric, dimension, tags);
    }
  }

  for (const [release, { total, crashed }] of sessions) {
    if (total > 0) add("session_total", total, release, {});
    if (crashed > 0) add("session_crashed", crashed, release, {});
  }

  return samples;
}
