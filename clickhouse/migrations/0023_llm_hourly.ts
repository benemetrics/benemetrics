import {
  llmCalls,
  llmHourly,
  llmHourlyMv,
  llmHourlySelect,
} from "../schema/llm-calls";
import { ttlExpression } from "../schema/table";
import type { ClickHouseMigration } from "./types";
import { readEventsInterval } from "./ttl";

// Per app and hour, the generations' counts, tokens, cost and latency
// quantiles by model, feature, source, release, environment and status, so
// the usage pages read hundreds of rows, not every call of the window. The
// view adds each insert as it comes: a call NATS delivers twice counts twice.
export const migration: ClickHouseMigration = {
  name: "0023_llm_hourly",
  statements: async (db) => {
    const interval = await readEventsInterval(db);
    const ttl = interval ? ttlExpression(interval.amount, interval.unit) : null;
    return [
      llmHourly.createTableSql({ ttlExpression: ttl }),
      llmHourlyMv.createSql,
      `INSERT INTO ${llmHourly.qualifiedName} (${llmHourly.insertColumnList}) ${llmHourlySelect(`${llmCalls.qualifiedName} FINAL`)}`,
    ];
  },
};
