import { natsFlagExposures } from "clickhouse/schema/flag-exposures";
import { natsFlagMetrics } from "clickhouse/schema/flag-metrics";

// The NATS subjects and streams, apart from the connection (nats.ts), so
// code and unit tests can name them without connecting.
export const TOPICS = {
  EVENTS: "benemetrics.events",
  LIVE: "benemetrics.live",
  METRICS: "benemetrics.metrics",
  FLAG_EXPOSURES: natsFlagExposures.spec.subject,
  FLAG_METRICS: natsFlagMetrics.spec.subject,
  FLAGS_CHANGED: "flags.changed",
  NOTIFY: "snotify.deliver",
};

export const STREAMS = {
  CONSUMERS: "CONSUMERS",
  QUEUE: "QUEUE",
  DLQ: "DLQ",
};
