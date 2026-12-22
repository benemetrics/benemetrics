import { llmHourly, llmHourlySelect } from "../schema/llm-calls";
import { ttlExpression } from "../schema/table";
import type { ClickHouseMigration } from "./types";
import { readEventsInterval } from "./ttl";

export const migration: ClickHouseMigration = {
  name: "0023_llm_hourly",
  statements: async (db) => {
    const interval = await readEventsInterval(db);
    const ttl = interval ? ttlExpression(interval.amount, interval.unit) : null;
    return [
      llmHourly.createTableSql({ ttlExpression: ttl }),
      `INSERT INTO ${llmHourly.qualifiedName} (${llmHourly.insertColumnList}) ${llmHourlySelect("")}`,
    ];
  },
};
