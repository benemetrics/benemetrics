// Keeps the hourly rollup of the LLM calls current: each run recomputes the
// hours of the calls received in the last ten minutes, from the calls with
// their duplicates collapsed (so a batch an exporter or NATS delivers twice is
// counted once), and a start catches up the last day. Recomputing an hour
// gives the same numbers, so correctness does not depend on a single replica;
// the Redis lock only keeps the others from repeating the same query.

import { redis } from "bun";
import { keys } from "./cache";
import { isClickHouseCircuitOpen, llmCallsDAO } from "clickhouse";
import { observability } from "./observability";

const reconcile = (lookbackMs: number) =>
  llmCallsDAO.reconcileHourly(new Date(Date.now() - lookbackMs).toISOString());

export function startLlmRollup() {
  reconcile(86_400_000).catch((err) => {
    console.error("[llm] catch-up of the hourly rollup failed:", err);
    observability.report(err);
  });
  return Bun.cron("* * * * *", async () => {
    try {
      if (
        (await redis.send("SET", [
          keys.llm.rollupLock,
          crypto.randomUUID(),
          "PX",
          "55000",
          "NX",
        ])) !== "OK" ||
        isClickHouseCircuitOpen()
      )
        return;
      await reconcile(1_800_000);
    } catch (err) {
      console.error("[llm] hourly rollup failed:", err);
      observability.report(err);
    }
  }).unref();
}
