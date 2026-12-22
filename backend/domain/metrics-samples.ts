import { validRelease, type ParsedItem } from "./envelope";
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

export async function pushSamples(
  target: { projectId: string; id: string },
  samples: ParsedSample[],
): Promise<void> {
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

function toRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === "object"
    ? (payload as Record<string, unknown>)
    : {};
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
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
  const countSessions = (attrs: unknown, total: number, crashed: number) => {
    const key = validRelease(toRecord(attrs).release) ?? "";
    const entry = sessions.get(key) ?? { total: 0, crashed: 0 };
    entry.total += total;
    entry.crashed += crashed;
    sessions.set(key, entry);
  };

  for (const item of items) {
    // A session counts once, on its first update (`init`); it is crashed when
    // an update reports `crashed`. `abnormal` is not a crash.
    if (item.header.type === "session") {
      const record = toRecord(item.payload);
      const sid = typeof record.sid === "string" && record.sid.length > 0 ? record.sid : undefined;
      if (sid) {
        const release = validRelease(toRecord(record.attrs).release) ?? "";
        if (record.init === true) add("session_started_unique", 1, release, {}, sid);
        if (record.status === "crashed") add("session_crashed_unique", 1, release, {}, sid);
      } else {
        countSessions(record.attrs, record.init === true ? 1 : 0, record.status === "crashed" ? 1 : 0);
      }
      continue;
    }
    // Server-mode SDKs pre-aggregate finished sessions.
    if (item.header.type === "sessions") {
      const record = toRecord(item.payload);
      for (const group of Array.isArray(record.aggregates)
        ? record.aggregates
        : []) {
        const g = toRecord(group);
        const n = (key: string) => Math.max(0, toFiniteNumber(g[key]) ?? 0);
        countSessions(
          record.attrs,
          n("exited") + n("errored") + n("abnormal") + n("crashed"),
          n("crashed"),
        );
      }
      continue;
    }
    if (item.header.type !== "event" && item.header.type !== "transaction") {
      continue;
    }
    const record = toRecord(item.payload);
    const trace = toRecord(toRecord(record.contexts).trace);
    const status = record.status ?? trace.status;
    const dimension =
      typeof record.transaction === "string" ? record.transaction : "";
    const tags: Record<string, string> =
      record.tags && typeof record.tags === "object"
        ? Object.fromEntries(
            Object.entries(record.tags as Record<string, unknown>)
              .filter(([, value]) =>
                ["string", "number", "boolean"].includes(typeof value),
              )
              .map(([key, value]) => [key, String(value)]),
          )
        : {};

    add("event_count", 1, dimension, tags);
    let hasDurationSentinel = false;
    if (item.header.type === "event") {
      // Anything outside the known levels (including a missing level) counts
      // as an error.
      const level =
        typeof record.level === "string" ? record.level.toLowerCase() : "";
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
          typeof status !== "string" ||
            ["ok", "cancelled", "unknown"].includes(status)
            ? 0
            : 1,
          dimension,
          tags,
        );
      }
    }

    const measurements =
      record.measurements ??
      trace.measurements ??
      Object.fromEntries(
        Object.entries(toRecord(trace.data))
          .filter(([key]) => key.startsWith("sentry.measurement."))
          .map(([key, value]) => [key.replace("sentry.measurement.", ""), value]),
      );
    if (!measurements || typeof measurements !== "object") continue;
    for (const [name, entry] of Object.entries(
      measurements as Record<string, unknown>,
    )) {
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
