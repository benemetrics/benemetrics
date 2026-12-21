import type { IssueFilter } from "backend/domain/issue-types";
import { chInsert, chQuery } from "../client";
import { chLimit, descKeyset, MAX_LIMIT } from "../cursor";
import { mergeParams, raw, where, type Fragment } from "../params";
import {
  issueEvents,
  issueStats,
  type IssueEventRow,
} from "../schema/events";

export interface IssueListRow {
  fingerprint: string;
  event_count: string | number;
  user_count: string | number;
  first_seen: string;
  last_seen: string;
  latest_title: string;
  latest_culprit: string;
  latest_level: string;
  latest_type: string;
  first_release: string;
  last_release: string;
  latest_tags: Record<string, string>;
  latest_event_id: string;
}

export interface IssueHistogramRow {
  bucket: string;
  count: number;
}

export interface IssueTimelineRow {
  eventId: string;
  messageId: string;
  receivedAt: string;
  title: string;
  level: string;
  release: string;
  environment: string;
  user: string;
  replayId: string;
}

const SORT_ALIASES = {
  new: "last_seen",
  frequent: "event_count",
  users: "user_count",
  "first-seen": "first_seen",
} as const;

type IssueSort = keyof typeof SORT_ALIASES;

function filterConditions(filter: IssueFilter): Fragment {
  const parts: Fragment[] = [];

  const add = (
    field: string,
    column: string,
    included?: string[],
    excluded?: string[],
    latest = false,
  ) => {
    if (included?.length) {
      parts.push(
        raw(
          latest
            ? `latest_${column} IN {${field}:Array(String)}`
            : `countIf(${column} IN {${field}:Array(String)}) > 0`,
          { [field]: included },
        ),
      );
    }
    if (excluded?.length) {
      const name = `x_${field}`;
      parts.push(
        raw(
          latest
            ? `latest_${column} NOT IN {${name}:Array(String)}`
            : `countIf(${column} IN {${name}:Array(String)}) = 0`,
          { [name]: excluded },
        ),
      );
    }
  };

  add("levels", "level", filter.levels, filter.excludedLevels);
  add(
    "environments",
    "environment",
    filter.environments,
    filter.excludedEnvironments,
  );
  add("users", "user", filter.users, filter.excludedUsers);
  add("releases", "release", filter.releases, filter.excludedReleases);
  add("types", "type", filter.types, filter.excludedTypes, true);

  for (const [index, tag] of (filter.tags ?? []).entries()) {
    const separator = tag.indexOf(":");
    if (separator <= 0 || separator === tag.length - 1) continue;
    const key = `tag${index}_key`;
    const value = `tag${index}_value`;
    parts.push(
      raw(
        `countIf(mapContains(tags, {${key}:String}) AND tags[{${key}:String}] = {${value}:String}) > 0`,
        { [key]: tag.slice(0, separator), [value]: tag.slice(separator + 1) },
      ),
    );
  }
  for (const [index, tag] of (filter.excludedTags ?? []).entries()) {
    const separator = tag.indexOf(":");
    if (separator <= 0 || separator === tag.length - 1) continue;
    const key = `xtag${index}_key`;
    const value = `xtag${index}_value`;
    parts.push(
      raw(
        `countIf(mapContains(tags, {${key}:String}) AND tags[{${key}:String}] = {${value}:String}) = 0`,
        { [key]: tag.slice(0, separator), [value]: tag.slice(separator + 1) },
      ),
    );
  }

  for (const [index, text] of (filter.text ?? []).entries()) {
    const name = `text${index}`;
    parts.push(
      raw(
        `(positionCaseInsensitive(latest_title, {${name}:String}) > 0 OR positionCaseInsensitive(latest_culprit, {${name}:String}) > 0 OR positionCaseInsensitive(fingerprint, {${name}:String}) > 0)`,
        { [name]: text },
      ),
    );
  }
  for (const [index, text] of (filter.excludedText ?? []).entries()) {
    const name = `xtext${index}`;
    parts.push(
      raw(
        `NOT (positionCaseInsensitive(latest_title, {${name}:String}) > 0 OR positionCaseInsensitive(latest_culprit, {${name}:String}) > 0 OR positionCaseInsensitive(fingerprint, {${name}:String}) > 0)`,
        { [name]: text },
      ),
    );
  }

  if (filter.after) {
    parts.push(
      raw(`last_seen >= parseDateTime64BestEffort({after:String}, 3)`, {
        after: filter.after,
      }),
    );
  }
  if (filter.until) {
    parts.push(
      raw(`last_seen <= parseDateTime64BestEffort({until:String}, 3)`, {
        until: filter.until,
      }),
    );
  }
  if (filter.timesSeenMin !== undefined) {
    parts.push(
      raw(`event_count >= {timesMin:UInt64}`, {
        timesMin: filter.timesSeenMin,
      }),
    );
  }
  if (filter.timesSeenMax !== undefined) {
    parts.push(
      raw(`event_count <= {timesMax:UInt64}`, {
        timesMax: filter.timesSeenMax,
      }),
    );
  }

  return parts.length === 0
    ? raw("1")
    : {
        sql: `(${parts.map((part) => part.sql).join(" AND ")})`,
        params: mergeParams(parts.map((part) => part.params)),
      };
}

function cursorWhere(
  sort: IssueSort,
  cursor: { value: string; fingerprint: string },
): Fragment {
  const alias = SORT_ALIASES[sort];
  if (sort === "frequent" || sort === "users") {
    return raw(
      `(${alias} < {cursorValue:UInt64} OR (${alias} = {cursorValue:UInt64} AND fingerprint < {cursorFingerprint:String}))`,
      {
        cursorValue: Number(cursor.value),
        cursorFingerprint: cursor.fingerprint,
      },
    );
  }
  return raw(
    `(${alias} < parseDateTime64BestEffort({cursorValue:String}, 3) OR (${alias} = parseDateTime64BestEffort({cursorValue:String}, 3) AND fingerprint < {cursorFingerprint:String}))`,
    {
      cursorValue: cursor.value,
      cursorFingerprint: cursor.fingerprint,
    },
  );
}

export const issueEventsDAO = {
  insert: (rows: readonly IssueEventRow[]) => chInsert(issueEvents, rows),

  async latestEnvelope(appId: string, fingerprint: string) {
    const [row] = await chQuery<{ messageId: string; projectId: string; culprit: string }>(
      raw(
        `SELECT messageId, projectId, culprit
           FROM ${issueEvents.qualifiedName}
          WHERE appId = {appId:String} AND fingerprint = {fingerprint:String}
          ORDER BY receivedAt DESC, eventId DESC, messageId DESC
          LIMIT 1`,
        { appId, fingerprint },
      ),
    );
    return row;
  },

  busy(options: {
    appId: string;
    minRate: number;
    cursor?: { count: number; fingerprint: string };
    limit?: number;
  }): Promise<{ fingerprint: string; count: number }[]> {
    return chQuery(raw(
      `SELECT fingerprint, toUInt32(uniqExact(eventId)) AS count
         FROM ${issueEvents.qualifiedName}
        WHERE appId = {appId:String}
          AND receivedAt >= now64(3) - INTERVAL 15 MINUTE
        GROUP BY fingerprint
       HAVING argMax(level, tuple(receivedAt, eventId)) IN ('error', 'fatal')
          AND toFloat32(count / 15) >= {minRate:Float32}
          ${options.cursor ? "AND (count, fingerprint) < ({count:UInt32}, {fingerprint:String})" : ""}
        ORDER BY count DESC, fingerprint DESC
        LIMIT {limit:UInt32}`,
      {
        appId: options.appId,
        minRate: options.minRate,
        ...options.cursor,
        limit: chLimit(options.limit ?? MAX_LIMIT),
      },
    ));
  },

  async list(options: {
    appId: string;
    filter?: IssueFilter;
    sort?: IssueSort;
    cursor?: { value: string; fingerprint: string };
    fingerprint?: string;
    fingerprints?: string[];
    limit?: number;
  }): Promise<IssueListRow[]> {
    const sort = options.sort ?? "new";
    const having = filterConditions(options.filter ?? {});
    const page = where([
      options.cursor ? cursorWhere(sort, options.cursor) : undefined,
    ]);
    const limit = chLimit(options.limit);
    const f = options.filter ?? {};
    const stats = ![
      f.levels,
      f.excludedLevels,
      f.environments,
      f.excludedEnvironments,
      f.users,
      f.excludedUsers,
      f.releases,
      f.excludedReleases,
      f.tags,
      f.excludedTags,
    ].some((list) => list?.length);

    return chQuery<IssueListRow>(
      raw(
        `SELECT *
           FROM (
             SELECT fingerprint,
                    ${
                      stats
                        ? `uniqCombined64Merge(events) AS event_count,
                    uniqCombined64Merge(users) AS user_count,
                    min(firstSeen) AS first_seen,
                    max(receivedAt) AS last_seen,
                    argMaxMerge(latestTitle) AS latest_title,
                    argMaxMerge(latestCulprit) AS latest_culprit,
                    argMaxMerge(latestLevel) AS latest_level,
                    argMaxMerge(latestType) AS latest_type,
                    argMinMerge(firstRelease) AS first_release,
                    argMaxMerge(lastRelease) AS last_release,
                    argMaxMerge(latestTags) AS latest_tags,
                    argMaxMerge(latestEventId) AS latest_event_id`
                        : `uniqExact(eventId) AS event_count,
                    uniqExactIf(user, user != '') AS user_count,
                    min(receivedAt) AS first_seen,
                    max(receivedAt) AS last_seen,
                    argMax(title, receivedAt) AS latest_title,
                    argMax(culprit, receivedAt) AS latest_culprit,
                    argMax(level, receivedAt) AS latest_level,
                    argMax(type, receivedAt) AS latest_type,
                    argMin(release, tuple(receivedAt, eventId)) AS first_release,
                    argMax(release, receivedAt) AS last_release,
                    argMax(tags, receivedAt) AS latest_tags,
                    argMax(eventId, receivedAt) AS latest_event_id`
                    }
               FROM ${stats ? issueStats.qualifiedName : issueEvents.qualifiedName}
              WHERE appId = {appId:String}
                ${options.fingerprint ? "AND fingerprint = {fingerprint:String}" : ""}
                ${options.fingerprints?.length ? "AND fingerprint IN {fingerprints:Array(String)}" : ""}
              GROUP BY fingerprint
             HAVING ${having.sql}
           ) AS issues
           ${page.sql}
          ORDER BY ${SORT_ALIASES[sort]} DESC, fingerprint DESC
          LIMIT {limit:UInt32}`,
        {
          appId: options.appId,
          limit,
          ...(options.fingerprint ? { fingerprint: options.fingerprint } : {}),
          ...(options.fingerprints?.length
            ? { fingerprints: options.fingerprints }
            : {}),
          ...having.params,
          ...page.params,
        },
      ),
    );
  },

  fingerprintOf: async (appId: string, eventId: string) =>
    (
      await chQuery<{ fingerprint: string }>(
        raw(
          `SELECT fingerprint
             FROM ${issueEvents.qualifiedName} FINAL
            WHERE appId = {appId:String} AND eventId = {eventId:String}
            ORDER BY receivedAt DESC
            LIMIT 1`,
          { appId, eventId },
        ),
      )
    )[0]?.fingerprint,

  histogram: (options: { appId: string; fingerprint: string }) =>
    chQuery<IssueHistogramRow>(
      raw(
        `SELECT toStartOfHour(receivedAt) AS bucket,
                toUInt32(uniqExact(eventId)) AS count
           FROM ${issueEvents.qualifiedName} FINAL
          WHERE appId = {appId:String}
            AND fingerprint = {fingerprint:String}
            AND receivedAt >= toStartOfHour(now64(3) - INTERVAL 23 HOUR)
          GROUP BY bucket
          ORDER BY bucket
            WITH FILL FROM toStartOfHour(now() - INTERVAL 23 HOUR)
                        TO toStartOfHour(now()) + INTERVAL 1 HOUR
                      STEP INTERVAL 1 HOUR`,
        { appId: options.appId, fingerprint: options.fingerprint },
      ),
    ),

  tagBreakdown: (options: {
    appId: string;
    fingerprint: string;
    key: string;
    limit?: number;
  }) =>
    chQuery<{ value: string; events: number; users: number }>(
      raw(
        `SELECT tags[{key:String}] AS value,
                toUInt32(uniqExact(eventId)) AS events,
                toUInt32(uniqExactIf(user, user != '')) AS users
           FROM ${issueEvents.qualifiedName} FINAL
          WHERE appId = {appId:String}
            AND fingerprint = {fingerprint:String}
            AND mapContains(tags, {key:String})
          GROUP BY value
          ORDER BY events DESC, value
          LIMIT {limit:UInt32}`,
        {
          appId: options.appId,
          fingerprint: options.fingerprint,
          key: options.key,
          limit: chLimit(options.limit),
        },
      ),
    ),

  async timeline(options: {
    appId: string;
    fingerprint: string;
    cursor?: string;
    limit?: number;
  }): Promise<IssueTimelineRow[]> {
    let after: Fragment | undefined;
    if (options.cursor) {
      const [anchor] = await chQuery<{ receivedAt: string }>(
        raw(
          `SELECT receivedAt FROM ${issueEvents.qualifiedName} FINAL
            WHERE appId = {appId:String} AND fingerprint = {fingerprint:String}
              AND eventId = {eventId:String}
            LIMIT 1`,
          {
            appId: options.appId,
            fingerprint: options.fingerprint,
            eventId: options.cursor,
          },
        ),
      );
      if (!anchor) return [];
      after = descKeyset("receivedAt", "eventId", {
        timestamp: anchor.receivedAt,
        id: options.cursor,
      });
    }

    return chQuery<IssueTimelineRow>(
      raw(
        `SELECT eventId, messageId, receivedAt, title, level, release,
                environment, user, replayId
           FROM ${issueEvents.qualifiedName} FINAL
           ${
             where([
               raw(`appId = {appId:String}`, { appId: options.appId }),
               raw(`fingerprint = {fingerprint:String}`, {
                 fingerprint: options.fingerprint,
               }),
               after,
             ]).sql
           }
          ORDER BY receivedAt DESC, eventId DESC
          LIMIT {limit:UInt32}`,
        {
          appId: options.appId,
          fingerprint: options.fingerprint,
          ...(after?.params ?? {}),
          limit: chLimit(options.limit),
        },
      ),
    );
  },
};
