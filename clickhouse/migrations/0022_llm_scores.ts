import { natsEngineConfig } from "../config";
import { llmScores, llmScoresMv, natsLlmScores } from "../schema/llm-scores";
import { ttlExpression } from "../schema/table";
import type { ClickHouseMigration } from "./types";
import { readEventsInterval } from "./ttl";

export const migration: ClickHouseMigration = {
  name: "0022_llm_scores",
  statements: async (db) => {
    const interval = await readEventsInterval(db);
    const ttl = interval ? ttlExpression(interval.amount, interval.unit) : null;
    return [
      llmScores.createTableSql({ ttlExpression: ttl }),
      natsLlmScores.createTableSql(natsEngineConfig),
      llmScoresMv.createSql,
    ];
  },
};
