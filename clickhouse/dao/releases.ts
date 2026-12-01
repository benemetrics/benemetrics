import { chQuery } from "../client";
import { raw } from "../params";
import { events, issueEvents } from "../schema/events";
import { metrics } from "../schema/metrics";
import { toIsoTimestamp } from "../time";

export interface ReleaseData {
  version: string;
  eventCount: number;
  firstSeen: string;
  lastSeen: string;
  issues: Array<{ fingerprint: string; firstSeen: string }>;
  userCount: number;
  fatalCount: number;
  replayCount: number;
  sessionCount: number;
  crashedSessionCount: number;
  trend: Array<{ bucketStart: string; count: number }>;
}

type Count = string | number;

export const releaseEventsDAO = {
  // No FINAL: uniqExact and min/max are not changed by redelivered rows.
  async list(projectId: string, appId: string): Promise<ReleaseData[]> {
    const listRows = await chQuery<{
      release: string;
      event_count: Count;
      first_seen: string;
      last_seen: string;
    }>(
      raw(
        `SELECT release,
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
                    AND metric = 'session_total'
                    AND appId = {appId:String}
                    AND dimension != ''
                  GROUP BY release)
          GROUP BY release
          ORDER BY first_seen DESC, release DESC
          LIMIT 100`,
        { projectId, appId },
      ),
    );
    if (listRows.length === 0) return [];

    const params = {
      projectId,
      appId,
      releases: listRows.map((row) => row.release),
    };
    const [issueRows, totalRows, sessionRows, trendRows] = await Promise.all([
      chQuery<{ release: string; fingerprint: string; first_seen: string }>(
        raw(
          `SELECT release, fingerprint, min(receivedAt) AS first_seen
             FROM ${issueEvents.qualifiedName}
            WHERE appId = {appId:String}
              AND release IN {releases:Array(String)}
            GROUP BY release, fingerprint`,
          params,
        ),
      ),
      chQuery<{
        release: string;
        user_count: Count;
        fatal_count: Count;
        replay_count: Count;
      }>(
        raw(
          `SELECT release,
                  uniqExactIf(user, user != '') AS user_count,
                  uniqExactIf(fingerprint, level = 'fatal') AS fatal_count,
                  uniqExactIf(replayId, replayId != '') AS replay_count
             FROM ${issueEvents.qualifiedName}
            WHERE appId = {appId:String}
              AND release IN {releases:Array(String)}
            GROUP BY release`,
          params,
        ),
      ),
      // FINAL: session counts are summed, so redelivered samples must collapse.
      chQuery<{ release: string; session_count: Count; crashed_count: Count }>(
        raw(
          `SELECT dimension AS release,
                  sumIf(value, metric = 'session_total') AS session_count,
                  sumIf(value, metric = 'session_crashed') AS crashed_count
             FROM ${metrics.qualifiedName} FINAL
            WHERE projectId = {projectId:String}
              AND metric IN ('session_total', 'session_crashed')
              AND appId = {appId:String}
              AND dimension IN {releases:Array(String)}
            GROUP BY release`,
          params,
        ),
      ),
      chQuery<{ release: string; bucket_start: string; count: Count }>(
        raw(
          `SELECT release,
                  toString(toStartOfHour(receivedAt)) AS bucket_start,
                  uniqExact(id) AS count
             FROM ${events.qualifiedName}
            WHERE projectId = {projectId:String}
              AND receivedAt >= toStartOfHour(now64(3)) - INTERVAL 23 HOUR
              AND appId = {appId:String}
              AND release IN {releases:Array(String)}
            GROUP BY release, bucket_start`,
          params,
        ),
      ),
    ]);

    const byRelease = new Map<string, ReleaseData>(
      listRows.map((row) => [
        row.release,
        {
          version: row.release,
          eventCount: Number(row.event_count),
          firstSeen: toIsoTimestamp(row.first_seen),
          lastSeen: toIsoTimestamp(row.last_seen),
          issues: [],
          userCount: 0,
          fatalCount: 0,
          replayCount: 0,
          sessionCount: 0,
          crashedSessionCount: 0,
          trend: [],
        },
      ]),
    );
    for (const row of issueRows) {
      byRelease.get(row.release)?.issues.push({
        fingerprint: row.fingerprint,
        firstSeen: toIsoTimestamp(row.first_seen),
      });
    }
    for (const row of totalRows) {
      const entry = byRelease.get(row.release);
      if (!entry) continue;
      entry.userCount = Number(row.user_count);
      entry.fatalCount = Number(row.fatal_count);
      entry.replayCount = Number(row.replay_count);
    }
    for (const row of sessionRows) {
      const entry = byRelease.get(row.release);
      if (!entry) continue;
      entry.sessionCount = Number(row.session_count);
      entry.crashedSessionCount = Number(row.crashed_count);
    }
    for (const row of trendRows) {
      byRelease.get(row.release)?.trend.push({
        bucketStart: toIsoTimestamp(row.bucket_start),
        count: Number(row.count),
      });
    }
    return [...byRelease.values()];
  },
};
