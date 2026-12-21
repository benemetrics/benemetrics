import { expect, it } from "bun:test";
import { natsTables } from "clickhouse/schema/nats-tables";
import { TOPICS } from "../topics";

it("lists every subject ClickHouse reads, so each gets a durable consumer at boot", () => {
  expect(natsTables.map(({ spec }) => spec.subject).sort()).toEqual(
    [
      `${TOPICS.EVENTS}.*.*`,
      TOPICS.METRICS,
      TOPICS.FLAG_EXPOSURES,
      TOPICS.FLAG_METRICS,
      TOPICS.LLM_CALLS,
      TOPICS.LLM_SCORES,
    ].sort(),
  );
});
