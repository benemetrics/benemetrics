import { natsEngineConfig } from "../config";
import { llmCalls, llmCallsMv, natsLlmCalls } from "../schema/llm-calls";
import { ttlExpression } from "../schema/table";
import type { ClickHouseMigration } from "./types";
import { readEventsInterval } from "./ttl";

export const migration: ClickHouseMigration = {
  name: "0019_llm_calls",
  statements: async (db) => {
    const interval = await readEventsInterval(db);
    const ttl = interval ? ttlExpression(interval.amount, interval.unit) : null;
    return [
      llmCalls.createTableSql({ ttlExpression: ttl }),
      natsLlmCalls.createTableSql(natsEngineConfig),
      llmCallsMv.createSql,
    ];
  },
};
