import {
  RECEIVED_AT_PARSE,
  chDateTime64,
  chMap,
  chMaterializedView,
  chNatsTable,
  chString,
  chTable,
  column,
  type TableRow,
} from "./table";

export const natsEvents = chNatsTable(
  "nats_events",
  {
    id: chString("id"),
    projectId: chString("projectId"),
    appId: chString("appId"),
    envelopeHeader: chString("envelopeHeader"),
    envelopeItems: chString("envelopeItems"),
    issueEvents: chString("issueEvents"),
    release: chString("release"),
    receivedAt: chString("receivedAt"),
    type: chString("type"),
  },
  { consumer: "clickhouse-events", subject: "benemetrics.events.*.*" },
);

// The first item of a type in the stored envelope ('' when there is none).
const firstItem = (types: string) =>
  `arrayFirst(item -> JSONExtractString(item, 'header', 'type') IN (${types}), JSONExtractArrayRaw(envelopeItems))`;
const eventLevel = `JSONExtractString(if(${firstItem("'event'")} != '', ${firstItem("'event'")}, ${firstItem("'transaction', 'span'")}), 'payload', 'level')`;

export const events = chTable(
  "benemetrics_events",
  {
    id: chString("id"),
    projectId: chString("projectId"),
    appId: chString("appId"),
    envelopeHeader: chString("envelopeHeader"),
    envelopeItems: chString("envelopeItems"),
    release: chString("release", { insert: false }),
    // The level the Events tab shows and filters by, derived as the
    // frontend's `eventLevel` (frontend/src/lib/event-view.ts) does: the
    // event's level (else the transaction's), debug read as info, and
    // otherwise info for a transaction and error for anything else.
    level: chString("level", {
      materialized: `multiIf(${eventLevel} = 'debug', 'info', ${eventLevel} IN ('fatal', 'error', 'warning', 'info'), ${eventLevel}, ${firstItem("'transaction', 'span'")} != '', 'info', 'error')`,
    }),
    receivedAt: chDateTime64("receivedAt"),
  },
  {
    engine: "ReplacingMergeTree()",
    orderBy: ["projectId", "receivedAt", "id", "appId"],
    ttl: true,
    settings:
      "index_granularity = 8192, fsync_after_insert = 1, fsync_part_directory = 1",
  },
);

export const eventsMv = chMaterializedView(
  "benemetrics_events_mv",
  events,
  `
  SELECT ${events.payloadSelectList},
         assumeNotNull(parsed_receivedAt) AS receivedAt
  FROM (
    SELECT ${events.payloadSelectList},
           ${RECEIVED_AT_PARSE} AS parsed_receivedAt
    FROM ${natsEvents.qualifiedName}
  )
  WHERE parsed_receivedAt IS NOT NULL
`,
);

export type EventRow = TableRow<typeof events>;

export const issueEvents = chTable(
  "benemetrics_issue_events",
  {
    appId: chString("appId"),
    projectId: chString("projectId"),
    eventId: chString("eventId"),
    messageId: chString("messageId"),
    fingerprint: chString("fingerprint"),
    title: chString("title"),
    culprit: chString("culprit"),
    type: chString("type"),
    level: chString("level"),
    release: chString("release"),
    environment: chString("environment"),
    user: chString("user"),
    replayId: chString("replayId"),
    tags: chMap("tags"),
    receivedAt: chDateTime64("receivedAt"),
  },
  {
    engine: "ReplacingMergeTree()",
    orderBy: ["appId", "fingerprint", "receivedAt", "eventId"],
    ttl: true,
  },
);

export const issueEventsMv = chMaterializedView(
  "benemetrics_issue_events_mv",
  issueEvents,
  `
  SELECT
    appId,
    projectId,
    JSONExtractString(item, 'eventId') AS eventId,
    id AS messageId,
    JSONExtractString(item, 'fingerprint') AS fingerprint,
    JSONExtractString(item, 'title') AS title,
    JSONExtractString(item, 'culprit') AS culprit,
    JSONExtractString(item, 'type') AS type,
    JSONExtractString(item, 'level') AS level,
    JSONExtractString(item, 'release') AS release,
    JSONExtractString(item, 'environment') AS environment,
    JSONExtractString(item, 'user') AS user,
    JSONExtractString(item, 'replayId') AS replayId,
    JSONExtract(item, 'tags', 'Map(String, String)') AS tags,
    assumeNotNull(parsed_receivedAt) AS receivedAt
  FROM (
    SELECT appId, projectId, id, issueEvents,
           ${RECEIVED_AT_PARSE} AS parsed_receivedAt
    FROM ${natsEvents.qualifiedName}
  )
  ARRAY JOIN JSONExtractArrayRaw(issueEvents) AS item
  WHERE parsed_receivedAt IS NOT NULL
    AND JSONExtractString(item, 'eventId') != ''
    AND JSONExtractString(item, 'fingerprint') != ''
`,
);

export type IssueEventRow = TableRow<typeof issueEvents>;

const latest = (type: string) =>
  `AggregateFunction(argMax, ${type}, DateTime64(3))`;

export const issueStats = chTable(
  "benemetrics_issue_stats",
  {
    appId: chString("appId"),
    fingerprint: chString("fingerprint"),
    projectId: chString("projectId"),
    eventCount: column<number>(
      "eventCount",
      "SimpleAggregateFunction(sum, UInt64)",
    ),
    users: column<string>("users", "AggregateFunction(uniqCombined64, String)"),
    firstSeen: column<string>(
      "firstSeen",
      "SimpleAggregateFunction(min, DateTime64(3))",
    ),
    receivedAt: column<string>(
      "receivedAt",
      "SimpleAggregateFunction(max, DateTime64(3))",
    ),
    latestTitle: column<string>("latestTitle", latest("String")),
    latestCulprit: column<string>("latestCulprit", latest("String")),
    latestLevel: column<string>("latestLevel", latest("String")),
    latestType: column<string>("latestType", latest("String")),
    lastRelease: column<string>("lastRelease", latest("String")),
    latestTags: column<string>("latestTags", latest("Map(String, String)")),
    latestEventId: column<string>("latestEventId", latest("String")),
    firstRelease: column<string>(
      "firstRelease",
      "AggregateFunction(argMin, String, Tuple(DateTime64(3), String))",
    ),
  },
  {
    engine: "AggregatingMergeTree()",
    orderBy: ["appId", "fingerprint", "projectId"],
    ttl: true,
  },
);

export const issueStatsSelect = (source: string) => `
  SELECT appId, fingerprint, projectId,
         count() AS eventCount,
         uniqCombined64StateIf(user, user != '') AS users,
         min(receivedAt) AS firstSeen,
         max(receivedAt) AS receivedAt,
         argMaxState(title, receivedAt) AS latestTitle,
         argMaxState(culprit, receivedAt) AS latestCulprit,
         argMaxState(level, receivedAt) AS latestLevel,
         argMaxState(type, receivedAt) AS latestType,
         argMaxState(release, receivedAt) AS lastRelease,
         argMaxState(tags, receivedAt) AS latestTags,
         argMaxState(eventId, receivedAt) AS latestEventId,
         argMinState(release, tuple(receivedAt, eventId)) AS firstRelease
  FROM ${source}
  GROUP BY appId, fingerprint, projectId
  SETTINGS prefer_column_name_to_alias = 1
`;

export const issueStatsMv = chMaterializedView(
  "benemetrics_issue_stats_mv",
  issueStats,
  issueStatsSelect(issueEvents.qualifiedName),
);
