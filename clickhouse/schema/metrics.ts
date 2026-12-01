import {
  RECEIVED_AT_PARSE,
  chDateTime64,
  chFloat64,
  chMaterializedView,
  chNatsTable,
  chString,
  chTable,
} from "./table";

export const natsMetrics = chNatsTable(
  "nats_metrics",
  {
    projectId: chString("projectId"),
    appId: chString("appId"),
    eventId: chString("eventId"),
    metric: chString("metric"),
    value: chFloat64("value"),
    dimension: chString("dimension"),
    tags: chString("tags"),
    receivedAt: chString("receivedAt"),
  },
  { consumer: "clickhouse-metrics", subject: "benemetrics.metrics" },
);

export const metrics = chTable(
  "benemetrics_metrics",
  {
    projectId: chString("projectId"),
    appId: chString("appId"),
    eventId: chString("eventId"),
    metric: chString("metric"),
    value: chFloat64("value"),
    dimension: chString("dimension"),
    tags: chString("tags"),
    receivedAt: chDateTime64("receivedAt"),
  },
  {
    engine: "ReplacingMergeTree()",
    orderBy: [
      "projectId",
      "appId",
      "metric",
      "receivedAt",
      "eventId",
      "dimension",
    ],
    ttl: true,
    settings:
      "index_granularity = 8192, fsync_after_insert = 1, fsync_part_directory = 1",
  },
);

export const metricsMv = chMaterializedView(
  "benemetrics_metrics_mv",
  metrics,
  `
  SELECT ${metrics.payloadSelectList},
         assumeNotNull(parsed_receivedAt) AS receivedAt
  FROM (
    SELECT ${metrics.payloadSelectList},
           ${RECEIVED_AT_PARSE} AS parsed_receivedAt
    FROM ${natsMetrics.qualifiedName}
  )
  WHERE parsed_receivedAt IS NOT NULL
`,
);

export interface MetricSample {
  projectId: string;
  appId: string;
  eventId: string;
  metric: string;
  value: number;
  dimension: string;
  tags: Record<string, string>;
  receivedAt: string;
}
