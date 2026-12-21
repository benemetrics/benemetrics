import {
  issueEvents,
  issueStats,
  issueStatsMv,
  issueStatsSelect,
} from "../schema/events";
import { ttlExpression } from "../schema/table";
import type { ClickHouseMigration } from "./types";
import { readEventsInterval } from "./ttl";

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
