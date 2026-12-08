import { chInsert, chQuery } from "../client";
import { chLimit, descKeyset } from "../cursor";
import { raw, where, type Fragment } from "../params";
import { events, type EventRow } from "../schema/events";
import { metrics } from "../schema/metrics";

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

  // The apps of the given projects: each app's 24h event count and its
  // latest release, the newest by first event or session, as on the
  // releases page. The first events come from the `releases` projection
  // (0014); the count reads only the last day, which the sort key bounds.
  // No FINAL: redelivered rows share an id, so uniqExact dedups the count,
  // and duplicates never change a release's first appearance. Only the
  // projects' live apps (as Postgres listed them) are read: a deleted app's
  // events stay until retention expires them, and must not take one of a
  // project's 200 rows from a live app.
  projectStats: (projects: { id: string; apps: { id: string }[] }[]) =>
    chQuery<{
      projectId: string;
      appId: string;
      events24h: number;
      release: string;
    }>(
      raw(
        `SELECT projectId, appId,
                toUInt32(sum(recent)) AS events24h,
                argMaxIf(release, first_seen, release != '') AS release
           FROM (SELECT projectId, appId, release,
                        sum(recent) AS recent,
                        min(first_seen) AS first_seen
                   FROM (SELECT projectId, appId, release,
                                toUInt64(0) AS recent,
                                min(receivedAt) AS first_seen
                           FROM ${events.qualifiedName}
                          WHERE projectId IN {projectIds:Array(String)}
                            AND appId IN {appIds:Array(String)}
                          GROUP BY projectId, appId, release
                         UNION ALL
                         -- release '' never wins the argMaxIf below.
                         SELECT projectId, appId, '' AS release,
                                uniqExact(id) AS recent,
                                min(receivedAt) AS first_seen
                           FROM ${events.qualifiedName}
                          WHERE projectId IN {projectIds:Array(String)}
                            AND appId IN {appIds:Array(String)}
                            AND receivedAt >= now64(3) - INTERVAL 1 DAY
                          GROUP BY projectId, appId
                         UNION ALL
                         SELECT projectId, appId, dimension AS release,
                                toUInt64(0) AS recent,
                                min(receivedAt) AS first_seen
                           FROM ${metrics.qualifiedName}
                          WHERE projectId IN {projectIds:Array(String)}
                            AND appId IN {appIds:Array(String)}
                            AND metric = 'session_total'
                          GROUP BY projectId, appId, release)
                  GROUP BY projectId, appId, release)
          GROUP BY projectId, appId
          LIMIT 200 BY projectId`,
        {
          projectIds: projects.map(({ id }) => id),
          appIds: projects.flatMap(({ apps }) => apps.map(({ id }) => id)),
        },
      ),
    ),

  insert: (rows: readonly Omit<EventRow, "level">[]): Promise<void> =>
    chInsert(events, rows),
};
