import { redis } from "bun";
import { keys } from "./cache";
import { isClickHouseCircuitOpen, llmCallsDAO } from "clickhouse";
import { observability } from "./observability";

export function startLlmRollup() {
  llmCallsDAO
    .reconcileHourly(new Date(Date.now() - 86_400_000).toISOString())
    .catch((err) => {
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
      await llmCallsDAO.reconcileHourly(
        new Date(
          Date.now() - (Date.now() % 3_600_000 < 60_000 ? 86_400_000 : 1_800_000),
        ).toISOString(),
      );
    } catch (err) {
      console.error("[llm] hourly rollup failed:", err);
      observability.report(err);
    }
  }).unref();
}
