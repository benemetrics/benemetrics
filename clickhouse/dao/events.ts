import { chInsert, chQuery } from "../client";
import { chLimit, descKeyset } from "../cursor";
import { raw, where } from "../params";
import { events, type EventRow } from "../schema/events";
import { metrics } from "../schema/metrics";
import { toIsoTimestamp } from "../time";

interface ListEventsOptions {
  cursor?: { id: string; timestamp: string };
  limit?: number;
  projectId?: string;
  appId?: string;
  since?: string;
  until?: string;
  level?: string;
}

export const eventsDAO = {
  async list(options: ListEventsOptions = {}): Promise<EventRow[]> {
    const limit = chLimit(options.limit);

    const after = options.cursor && descKeyset("receivedAt", "id", options.cursor);

    const filters = where([
      raw(`position(envelopeItems, '"type":"replay_event"') = 0`),
      options.projectId
        ? raw(`projectId = {projectId:String}`, {
            projectId: options.projectId,
          })
        : undefined,
      options.appId
        ? raw(`appId = {appId:String}`, { appId: options.appId })
        : undefined,
      options.since
        ? raw(
            `receivedAt >= parseDateTime64BestEffortOrNull({since:String}, 3)`,
            { since: options.since },
          )
        : undefined,
      options.until
        ? raw(
            `receivedAt <= parseDateTime64BestEffortOrNull({until:String}, 3)`,
            { until: options.until },
          )
        : undefined,
      options.level
        ? raw(`level = {level:String}`, { level: options.level })
        : undefined,
      after,
    ]);

    return chQuery<EventRow>(
      raw(
        `SELECT ${events.selectList}
           FROM ${events.qualifiedName} FINAL
           ${filters.sql}
          ORDER BY receivedAt DESC, id DESC
          LIMIT {limit:UInt32}`,
        { ...filters.params, limit },
      ),
    );
  },

  // `projectId` is the sort-key prefix: without it the lookup scans every
  // project's parts. Event ids come from the client, so two apps can share
  // one: `appId` picks the app's own.
  async findById(
    id: string,
    projectId?: string,
    appId?: string,
  ): Promise<EventRow | undefined> {
    const filters = where([
      projectId
        ? raw(`projectId = {projectId:String}`, { projectId })
        : undefined,
      appId ? raw(`appId = {appId:String}`, { appId }) : undefined,
      raw(`id = {id:String}`, { id }),
    ]);
    return (
      await chQuery<EventRow>(
        raw(
          `SELECT ${events.selectList}
           FROM ${events.qualifiedName} FINAL
           ${filters.sql}
          LIMIT 1`,
          filters.params,
        ),
      )
    )[0];
  },

  countProjectEvents: (projectId: string, since: string) =>
    chQuery<{ count: number }>(
      raw(
        `SELECT toUInt32(count()) AS count
           FROM ${events.qualifiedName}
          WHERE projectId = {projectId:String}
            AND receivedAt >= greatest(parseDateTime64BestEffort({since:String}, 3),
                                       now64(3) - INTERVAL 1 DAY)`,
        { projectId, since },
      ),
    ).then(([row]) => ({ count: row?.count ?? 0 })),

  appReleases: async (projectId: string, appIds: string[]) =>
    (
      await chQuery<{
        appId: string;
        release: string;
        session_count: string | number;
        crashed_count: string | number;
        trend: Array<[string, string | number]>;
      }>(
        raw(
          `SELECT stats.appId AS appId,
                  stats.release AS release,
                  sessions.session_count AS session_count,
                  sessions.crashed_count AS crashed_count,
                  trend.trend AS trend
             FROM (SELECT appId,
                          argMaxIf(release, (first_seen, release), release != '') AS release
                     FROM (SELECT appId, release,
                                  min(first_seen) AS first_seen
                             FROM (SELECT appId, release,
                                          min(receivedAt) AS first_seen
                                     FROM ${events.qualifiedName}
                                    WHERE projectId = {projectId:String}
                           AND appId IN {appIds:Array(String)}
                                    GROUP BY appId, release
                                   UNION ALL
                                   SELECT appId, dimension AS release,
                                          min(receivedAt) AS first_seen
                                     FROM ${metrics.qualifiedName}
                                    WHERE projectId = {projectId:String}
                           AND appId IN {appIds:Array(String)}
                                      AND metric IN ('session_total', 'session_crashed', 'session_started_unique', 'session_crashed_unique')
                                    GROUP BY appId, release)
                            GROUP BY appId, release)
                    GROUP BY appId) AS stats
             LEFT JOIN (SELECT appId,
                               sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_started_unique') AS session_count,
                               sumIf(value, metric = 'session_crashed') + uniqExactIf((dimension, eventId), metric = 'session_crashed_unique') AS crashed_count
                          FROM ${metrics.qualifiedName} FINAL
                         WHERE projectId = {projectId:String}
                           AND appId IN {appIds:Array(String)}
                           AND metric IN ('session_total', 'session_crashed', 'session_started_unique', 'session_crashed_unique')
                           AND (appId, dimension) IN (
                                 SELECT appId, release
                                   FROM ${events.qualifiedName}
                                  WHERE projectId = {projectId:String}
                           AND appId IN {appIds:Array(String)}
                                    AND release != ''
                                    AND receivedAt >= now64(3) - INTERVAL 3 DAY
                                 UNION ALL
                                 SELECT appId, dimension
                                   FROM ${metrics.qualifiedName}
                                  WHERE projectId = {projectId:String}
                           AND appId IN {appIds:Array(String)}
                                    AND metric IN ('session_total', 'session_crashed', 'session_started_unique', 'session_crashed_unique')
                                    AND dimension != ''
                                    AND receivedAt >= now64(3) - INTERVAL 3 DAY)
                         GROUP BY appId) AS sessions USING appId
             LEFT JOIN (SELECT appId, groupArray((bucket_start, count)) AS trend
                          FROM (SELECT appId,
                                       toString(toStartOfHour(receivedAt)) AS bucket_start,
                                       uniqExact(id) AS count
                                  FROM ${events.qualifiedName}
                                 WHERE projectId = {projectId:String}
                           AND appId IN {appIds:Array(String)}
                                   AND receivedAt >= toStartOfHour(now64(3)) - INTERVAL 23 HOUR
                                 GROUP BY appId, bucket_start)
                         GROUP BY appId) AS trend USING appId`,
          { projectId, appIds },
        ),
      )
    ).map((row) => ({
      appId: row.appId,
      release: row.release,
      sessionCount: Number(row.session_count),
      crashedSessionCount: Number(row.crashed_count),
      trend: row.trend.map(([bucketStart, count]) => ({
        bucketStart: toIsoTimestamp(bucketStart),
        count: Number(count),
      })),
    })),

  insert: (rows: readonly Omit<EventRow, "level">[]): Promise<void> =>
    chInsert(events, rows),
};
