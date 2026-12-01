// Applied-migration history. ReplacingMergeTree so a retried record insert
// collapses on FINAL reads.

import { chDateTime64, chString, chTable } from "./table";

export const clickhouseMigrations = chTable(
  "clickhouse_migrations",
  {
    name: chString("name"),
    appliedAt: chDateTime64("appliedAt", {
      default: "now64(3)",
      insert: false,
    }),
  },
  {
    engine: "ReplacingMergeTree()",
    orderBy: ["name"],
  },
);
