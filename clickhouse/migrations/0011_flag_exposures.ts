import { flagExposures } from "../schema/flag-exposures";
import type { ClickHouseMigration } from "./types";

// Exposure events for flag experiment denominators. A plain store table with
// a direct insert path: exposures are logged synchronously on evaluation, and
// stats must see a logged exposure immediately, so there is no NATS engine in
// between. Repeat evaluations are deduped at read time with countDistinct.
export const migration: ClickHouseMigration = {
  name: "0011_flag_exposures",
  statements: async () => [flagExposures.createTableSql()],
};
