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

  // A project's events received since `since`, at most the last 24 hours: an
  // older `since` counts from 24 hours ago (the browser's clock may be off,
  // so it is clamped, not refused). The range is read only, which the
  // (projectId, receivedAt) sort key bounds, so a count reads at most a day
  // of the project's rows. count() reads no column beyond the key; a
  // redelivered event counts twice until merges drop the duplicate (no
  // FINAL, no uniq(id), which would read every id). It counts every app of
  // the project, a deleted one's events included. An aggregate without
  // GROUP BY always returns its one row.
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

  // A page of a project's apps: each app's latest release, the newest by
  // first event or session, as on the releases page. The first events come
  // from the `releases` projections (0014). No FINAL: duplicates never change
  // a release's first appearance. One row per app given, at most a page.
  appReleases: (projectId: string, appIds: string[]) =>
    chQuery<{ appId: string; release: string }>(
      raw(
        `SELECT appId, argMaxIf(release, first_seen, release != '') AS release
           FROM (SELECT projectId, appId, release,
                        min(first_seen) AS first_seen
                   FROM (SELECT projectId, appId, release,
                                min(receivedAt) AS first_seen
                           FROM ${events.qualifiedName}
                          WHERE projectId = {projectId:String}
                            AND appId IN {appIds:Array(String)}
                          GROUP BY projectId, appId, release
                         UNION ALL
                         SELECT projectId, appId, dimension AS release,
                                min(receivedAt) AS first_seen
                           FROM ${metrics.qualifiedName}
                          WHERE projectId = {projectId:String}
                            AND appId IN {appIds:Array(String)}
                            AND metric = 'session_total'
                          GROUP BY projectId, appId, release)
                  GROUP BY projectId, appId, release)
          GROUP BY projectId, appId
          LIMIT 200`,
        { projectId, appIds },
      ),
    ),

  insert: (rows: readonly Omit<EventRow, "level">[]): Promise<void> =>
    chInsert(events, rows),
};
