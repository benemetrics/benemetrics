import { issueEvents, issueEventsMv } from "../schema/events";
import { ttlExpression } from "../schema/table";
import type { ClickHouseMigration } from "./types";
import { readEventsInterval } from "./ttl";

export const migration: ClickHouseMigration = {
  name: "0008_issue_events",
  statements: async (db) => {
    const interval = await readEventsInterval(db);
    const ttl = interval ? ttlExpression(interval.amount, interval.unit) : null;
    return [
      issueEvents.createTableSql({ ttlExpression: ttl }),
      issueEventsMv.createSql,
    ];
  },
};
