import { chQuery } from "../client";
import { chLimit } from "../cursor";
import { raw } from "../params";
import { events, issueEvents } from "../schema/events";
import { metrics } from "../schema/metrics";
import { toIsoTimestamp } from "../time";

export interface ReleaseData {
  version: string;
  eventCount: number;
  firstSeen: string;
  lastSeen: string;
  issues: Array<{ fingerprint: string; fatal: boolean; isNew: boolean }>;
  environments: string[];
  userCount: number;
  replayCount: number;
  sessionCount: number;
  crashedSessionCount: number;
  trend: Array<{ bucketStart: string; count: number }>;
}

type Count = string | number;

export const releaseEventsDAO = {
  // A page of releases, each joined to its issues, environments, users,
  // replays, sessions and 24h trend. The joined aggregates keep only the
  // listed releases. Materializing `listed` computes the page only once for
  // the joins and IN sets; the projections also pre-aggregate release and
  // hourly event data. No FINAL except on sessions: uniqExact, groupUniqArray and
  // min/max are not changed by redelivered rows, but session counts are
  // summed, so redelivered samples must collapse.
  async list(
    projectId: string,
    appId: string,
    page: { limit?: number; after?: { firstSeen: string; version: string } } = {},
  ): Promise<ReleaseData[]> {
    const rows = await chQuery<{
      release: string;
      event_count: Count;
      first_seen: string;
      last_seen: string;
      issues: Array<[string, Count, Count]>;
      environments: string[];
      user_count: Count;
      replay_count: Count;
      session_count: Count;
      crashed_count: Count;
      trend: Array<[string, Count]>;
    }>(
      raw(
        `WITH listed AS MATERIALIZED (
                SELECT release,
                       sum(event_count) AS event_count,
                       min(first_seen) AS first_seen,
                       max(last_seen) AS last_seen
                  FROM (SELECT release,
                               uniqExact(id) AS event_count,
                               min(receivedAt) AS first_seen,
                               max(receivedAt) AS last_seen
                          FROM ${events.qualifiedName}
                         WHERE projectId = {projectId:String}
                           AND appId = {appId:String}
                           AND release != ''
                         GROUP BY release
                        UNION ALL
                        SELECT dimension AS release,
                               toUInt64(0) AS event_count,
                               min(receivedAt) AS first_seen,
                               max(receivedAt) AS last_seen
                          FROM ${metrics.qualifiedName}
                         WHERE projectId = {projectId:String}
                           AND metric IN ('session_total', 'session_crashed', 'session_started_unique', 'session_crashed_unique')
                           AND appId = {appId:String}
                           AND dimension != ''
                         GROUP BY release)
                 GROUP BY release
                ${page.after ? "HAVING (first_seen, release) < (parseDateTime64BestEffort({afterSeen:String}, 3), {afterVersion:String})" : ""}
                 ORDER BY first_seen DESC, release DESC
                 LIMIT {limit:UInt32})
         SELECT listed.release AS release,
                listed.event_count AS event_count,
                listed.first_seen AS first_seen,
                listed.last_seen AS last_seen,
                issues.issues AS issues,
                issues.environments AS environments,
                issues.user_count AS user_count,
                issues.replay_count AS replay_count,
                sessions.session_count AS session_count,
                sessions.crashed_count AS crashed_count,
                trend.trend AS trend
           FROM listed
           LEFT JOIN (SELECT release,
                             groupArray((fingerprint, fatal, release = first_release)) AS issues,
                             arraySort(groupUniqArrayArray(environments)) AS environments,
                             uniqExactMerge(users) AS user_count,
                             uniqExactMerge(replays) AS replay_count
                        FROM (SELECT release,
                                     fingerprint,
                                     max(level = 'fatal') AS fatal,
                                     groupUniqArrayIf(environment, environment != '') AS environments,
                                     uniqExactState(nullIf(user, '')) AS users,
                                     uniqExactState(nullIf(replayId, '')) AS replays
                                FROM ${issueEvents.qualifiedName}
                               WHERE appId = {appId:String}
                                 AND release IN (SELECT release FROM listed)
                               GROUP BY release, fingerprint) AS per_release
                        -- The release of the issue's earliest retained event,
                        -- as the issues list reports it.
                        LEFT JOIN (SELECT fingerprint,
                                          argMin(release, tuple(receivedAt, eventId)) AS first_release
                                     FROM ${issueEvents.qualifiedName}
                                    WHERE appId = {appId:String}
                                    GROUP BY fingerprint) AS firsts USING fingerprint
                       GROUP BY release) AS issues USING release
           LEFT JOIN (SELECT dimension AS release,
                             sumIf(value, metric = 'session_total') + uniqExactIf(eventId, metric = 'session_started_unique') AS session_count,
                             sumIf(value, metric = 'session_crashed') + uniqExactIf(eventId, metric = 'session_crashed_unique') AS crashed_count
                        FROM ${metrics.qualifiedName} FINAL
                       WHERE projectId = {projectId:String}
                         AND metric IN ('session_total', 'session_crashed', 'session_started_unique', 'session_crashed_unique')
                         AND appId = {appId:String}
                         AND dimension IN (SELECT release FROM listed)
                       GROUP BY release) AS sessions USING release
           LEFT JOIN (SELECT release, groupArray((bucket_start, count)) AS trend
                        FROM (SELECT release,
                                     toString(toStartOfHour(receivedAt)) AS bucket_start,
                                     uniqExact(id) AS count
                                FROM ${events.qualifiedName}
                               WHERE projectId = {projectId:String}
                                 AND toStartOfHour(receivedAt) >= toStartOfHour(now64(3)) - INTERVAL 23 HOUR
                                 AND appId = {appId:String}
                                 AND release IN (SELECT release FROM listed)
                               GROUP BY release, bucket_start)
                       GROUP BY release) AS trend USING release
          ORDER BY first_seen DESC, listed.release DESC
          SETTINGS enable_materialized_cte=1`,
        {
          projectId, appId, limit: chLimit(page.limit) + 1,
          ...(page.after && { afterSeen: page.after.firstSeen, afterVersion: page.after.version }),
        },
      ),
    );
    return rows.map((row) => ({
      version: row.release,
      eventCount: Number(row.event_count),
      firstSeen: toIsoTimestamp(row.first_seen),
      lastSeen: toIsoTimestamp(row.last_seen),
      issues: row.issues.map(([fingerprint, fatal, isNew]) => ({
        fingerprint,
        fatal: Number(fatal) === 1,
        isNew: Number(isNew) === 1,
      })),
      environments: row.environments,
      userCount: Number(row.user_count),
      replayCount: Number(row.replay_count),
      sessionCount: Number(row.session_count),
      crashedSessionCount: Number(row.crashed_count),
      trend: row.trend.map(([bucketStart, count]) => ({
        bucketStart: toIsoTimestamp(bucketStart),
        count: Number(count),
      })),
    }));
  },

  // Overall counts stay accurate while the browser loads releases one page at a time.
  async totals(projectId: string, appId: string) {
    const [row] = await chQuery<{ active: Count; dead: Count; event_count: Count }>(raw(
      `SELECT countIf(last_seen >= now64(3) - INTERVAL 3 DAY) AS active,
              countIf(last_seen < now64(3) - INTERVAL 3 DAY) AS dead,
              sum(event_count) AS event_count
         FROM (SELECT release, sum(event_count) AS event_count, max(last_seen) AS last_seen
                 FROM (SELECT release, uniqExact(id) AS event_count, max(receivedAt) AS last_seen
                         FROM ${events.qualifiedName}
                        WHERE projectId = {projectId:String} AND appId = {appId:String} AND release != ''
                        GROUP BY release
                       UNION ALL
                       SELECT dimension AS release, toUInt64(0) AS event_count, max(receivedAt) AS last_seen
                         FROM ${metrics.qualifiedName}
                        WHERE projectId = {projectId:String} AND appId = {appId:String}
                          AND metric IN ('session_total', 'session_crashed', 'session_started_unique', 'session_crashed_unique') AND dimension != ''
                        GROUP BY dimension)
                GROUP BY release)`,
      { projectId, appId },
    ));
    return { active: Number(row?.active ?? 0), dead: Number(row?.dead ?? 0), eventCount: Number(row?.event_count ?? 0) };
  },

  // The app's sessions and crashed sessions over its active releases: those
  // with an event or a session start in the last 3 days, as the releases page
  // marks them active. FINAL: session counts are summed.
  async crashFree(
    projectId: string,
    appId: string,
  ): Promise<{ sessionCount: number; crashedSessionCount: number }> {
    const [row] = await chQuery<{ session_count: Count; crashed_count: Count }>(
      raw(
        `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_started_unique') AS session_count,
                sumIf(value, metric = 'session_crashed') + uniqExactIf((dimension, eventId), metric = 'session_crashed_unique') AS crashed_count
           FROM ${metrics.qualifiedName} FINAL
          WHERE projectId = {projectId:String}
            AND appId = {appId:String}
            AND metric IN ('session_total', 'session_crashed', 'session_started_unique', 'session_crashed_unique')
            AND dimension IN (SELECT release
                                FROM ${events.qualifiedName}
                               WHERE projectId = {projectId:String}
                                 AND appId = {appId:String}
                                 AND release != ''
                                 AND receivedAt >= now64(3) - INTERVAL 3 DAY
                              UNION ALL
                              SELECT dimension
                                FROM ${metrics.qualifiedName}
                               WHERE projectId = {projectId:String}
                                 AND appId = {appId:String}
                                 AND metric IN ('session_total', 'session_crashed', 'session_started_unique', 'session_crashed_unique')
                                 AND dimension != ''
                                 AND receivedAt >= now64(3) - INTERVAL 3 DAY)`,
        { projectId, appId },
      ),
    );
    return {
      sessionCount: Number(row?.session_count ?? 0),
      crashedSessionCount: Number(row?.crashed_count ?? 0),
    };
  },
};
