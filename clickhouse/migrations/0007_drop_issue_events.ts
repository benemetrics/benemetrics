import { clickhouseConfig } from "../config";
import { quoteIdentifier } from "../schema/table";
import type { ClickHouseMigration } from "./types";

// The issue read model moved to Postgres. Drop the old derived index and its
// view; raw event payloads stay in `benemetrics_events`.
export const migration: ClickHouseMigration = {
  name: "0007_drop_issue_events",
  statements: () => [
    `DROP TABLE IF EXISTS ${quoteIdentifier(clickhouseConfig.database)}.${quoteIdentifier("benemetrics_issue_events_mv")}`,
    `DROP TABLE IF EXISTS ${quoteIdentifier(clickhouseConfig.database)}.${quoteIdentifier("benemetrics_issue_events")}`,
  ],
};
