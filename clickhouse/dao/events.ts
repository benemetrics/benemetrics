import { chInsert, chQuery } from "../client";
import { chLimit, descKeyset } from "../cursor";
import { raw, where, type Fragment } from "../params";
import { events, type EventRow } from "../schema/events";
import { metrics } from "../schema/metrics";
import { toIsoTimestamp } from "../time";

interface ListEventsOptions {
  cursor?: string;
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

    // Keyset pagination: `cursor` is the id of the last event the caller saw.
    // Its `receivedAt` anchors the slice, so a deep page never scans (or
    // counts) the events before it.
    let after: Fragment | undefined;
    if (options.cursor) {
      const anchor = await eventsDAO.findById(
        options.cursor,
        options.projectId,
        options.appId,
      );
      if (!anchor) return [];
      after = descKeyset("receivedAt", "id", {
        timestamp: anchor.receivedAt,
        id: anchor.id,
      });
    }

    const filters = where([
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

  // Per app: the 24h event count; its latest release, the newest by first
  // event or session, ties to the higher version, as on the releases page;
  // its sessions and crashed sessions over its active releases (an event or
  // a session start in the last 3 days), as releaseEventsDAO.crashFree; and
  // its events per hour over the last 24 hours. No FINAL but on sessions:
  // redelivered rows share an id, so uniqExact dedups the counts, and
  // duplicates never change a release's first appearance; session counts are
  // summed, so redelivered samples must collapse.
  projectStats: async (projectId: string) =>
    (
      await chQuery<{
        appId: string;
        events24h: number;
        release: string;
        session_count: string | number;
        crashed_count: string | number;
        trend: Array<[string, string | number]>;
      }>(
        raw(
          `SELECT stats.appId AS appId,
                  stats.events24h AS events24h,
                  stats.release AS release,
                  sessions.session_count AS session_count,
                  sessions.crashed_count AS crashed_count,
                  trend.trend AS trend
             FROM (SELECT appId,
                          toUInt32(sum(recent)) AS events24h,
                          argMaxIf(release, (first_seen, release), release != '') AS release
                     FROM (SELECT appId, release,
                                  sum(recent) AS recent,
                                  min(first_seen) AS first_seen
                             FROM (SELECT appId, release,
                                          uniqExactIf(id, receivedAt >= now64(3) - INTERVAL 1 DAY) AS recent,
                                          min(receivedAt) AS first_seen
                                     FROM ${events.qualifiedName}
                                    WHERE projectId = {projectId:String}
                                    GROUP BY appId, release
                                   UNION ALL
                                   SELECT appId, dimension AS release,
                                          toUInt64(0) AS recent,
                                          min(receivedAt) AS first_seen
                                     FROM ${metrics.qualifiedName}
                                    WHERE projectId = {projectId:String}
                                      AND metric = 'session_total'
                                    GROUP BY appId, release)
                            GROUP BY appId, release)
                    GROUP BY appId) AS stats
             LEFT JOIN (SELECT appId,
                               sumIf(value, metric = 'session_total') AS session_count,
                               sumIf(value, metric = 'session_crashed') AS crashed_count
                          FROM ${metrics.qualifiedName} FINAL
                         WHERE projectId = {projectId:String}
                           AND metric IN ('session_total', 'session_crashed')
                           AND (appId, dimension) IN (
                                 SELECT appId, release
                                   FROM ${events.qualifiedName}
                                  WHERE projectId = {projectId:String}
                                    AND release != ''
                                    AND receivedAt >= now64(3) - INTERVAL 3 DAY
                                 UNION ALL
                                 SELECT appId, dimension
                                   FROM ${metrics.qualifiedName}
                                  WHERE projectId = {projectId:String}
                                    AND metric = 'session_total'
                                    AND dimension != ''
                                    AND receivedAt >= now64(3) - INTERVAL 3 DAY)
                         GROUP BY appId) AS sessions USING appId
             LEFT JOIN (SELECT appId, groupArray((bucket_start, count)) AS trend
                          FROM (SELECT appId,
                                       toString(toStartOfHour(receivedAt)) AS bucket_start,
                                       uniqExact(id) AS count
                                  FROM ${events.qualifiedName}
                                 WHERE projectId = {projectId:String}
                                   AND receivedAt >= toStartOfHour(now64(3)) - INTERVAL 23 HOUR
                                 GROUP BY appId, bucket_start)
                         GROUP BY appId) AS trend USING appId`,
          { projectId },
        ),
      )
    ).map((row) => ({
      appId: row.appId,
      events24h: row.events24h,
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
