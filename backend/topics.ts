import { natsFlagExposures } from "clickhouse/schema/flag-exposures";
import { natsFlagMetrics } from "clickhouse/schema/flag-metrics";
import { natsLlmCalls } from "clickhouse/schema/llm-calls";
import { natsLlmScores } from "clickhouse/schema/llm-scores";
import { STREAM_CONSUMERS } from "./stream-consumers";

// The NATS subjects and streams, apart from the connection (nats.ts), so
// code and unit tests can name them without connecting.
export const TOPICS = {
  EVENTS: "benemetrics.events",
  LIVE: "benemetrics.live",
  METRICS: "benemetrics.metrics",
  FLAG_EXPOSURES: natsFlagExposures.spec.subject,
  FLAG_METRICS: natsFlagMetrics.spec.subject,
  LLM_CALLS: natsLlmCalls.spec.subject,
  LLM_SCORES: natsLlmScores.spec.subject,
  FLAGS_CHANGED: "flags.changed",
  NOTIFY: "snotify.deliver",
};

export const STREAMS = {
  CONSUMERS: "CONSUMERS",
  QUEUE: "QUEUE",
  DLQ: "DLQ",
};

// The advisories the DLQ stream keeps: one consumer's messages that ran out of
// deliveries, each naming the stream sequence of the original.
export const MAX_DELIVERIES = {
  notifications: `$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.${STREAMS.QUEUE}.${STREAM_CONSUMERS.notifications}`,
  events: `$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.${STREAMS.CONSUMERS}.${STREAM_CONSUMERS.events}`,
};
