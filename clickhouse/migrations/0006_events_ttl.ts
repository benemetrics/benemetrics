import { events } from "../schema/events";
import { metrics } from "../schema/metrics";
import { DEFAULT_EVENTS_TTL, ttlExpression } from "../schema/table";
import type { ClickHouseMigration } from "./types";
import { readEventsInterval } from "./ttl";

// The events and the metric samples share one lifetime. Boot seeds the
// default only when the table carries no TTL at all — an admin's retention
// (also "no retention") is never overwritten afterwards. `REMOVE TTL` leaves
// an installation without a lifetime; from then on boot never reseeds it
// because this migration is recorded as applied once.
export const migration: ClickHouseMigration = {
  name: "0006_events_ttl",
  statements: async (db) => {
    if (await readEventsInterval(db)) return [];
    const expression = ttlExpression(
      DEFAULT_EVENTS_TTL.amount,
      DEFAULT_EVENTS_TTL.unit,
    );
    return [events, metrics].map(
      (table) => `ALTER TABLE ${table.qualifiedName} MODIFY TTL ${expression}`,
    );
  },
};
