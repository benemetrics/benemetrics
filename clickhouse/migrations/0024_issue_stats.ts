import {
  issueEvents,
  issueStats,
  issueStatsMv,
  issueStatsSelect,
} from "../schema/events";
import { ttlExpression } from "../schema/table";
import type { ClickHouseMigration } from "./types";
import { readEventsInterval } from "./ttl";

// One row per issue: its counts, first and last time, and latest values, so
// the issue list reads one row per issue, not every event of the app. Events
// and users are counted as distinct ids (approximately, within 1%), so an
// event stored twice counts once; an issue keeps its counts until its last
// event expires.
export const migration: ClickHouseMigration = {
  name: "0024_issue_stats",
  statements: async (db) => {
    const interval = await readEventsInterval(db);
    const ttl = interval ? ttlExpression(interval.amount, interval.unit) : null;
    return [
      issueStats.createTableSql({ ttlExpression: ttl }),
      issueStatsMv.createSql,
      `INSERT INTO ${issueStats.qualifiedName} (${issueStats.insertColumnList}) ${issueStatsSelect(`${issueEvents.qualifiedName} FINAL`)}`,
    ];
  },
};
