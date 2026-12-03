// The periodic threshold evaluator. `Bun.cron` schedules the next fire only
// after the callback settles. Correctness does not depend on a single leader
// (the cooldown claim is atomic); the Redis lock only keeps the other
// replicas from repeating the same ClickHouse queries in the same tick.

import { redis } from "bun";
import { keys } from "../cache";
import { isClickHouseCircuitOpen } from "clickhouse";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { evaluateThresholdRules } from "./evaluation";

export function startAlertSweeper() {
  return Bun.cron(
    process.env.ALERT_EVALUATION_CRON ?? "* * * * *",
    async () => {
      try {
        if (
          (await redis.send("SET", [
            keys.alerts.sweeperLock,
            crypto.randomUUID(),
            "PX",
            "55000",
            "NX",
          ])) !== "OK"
        )
          return;

        // A down ClickHouse would fail every app's evaluation; skip the whole
        // sweep instead of hammering the circuit.
        if (isClickHouseCircuitOpen()) return;

        const apps = await alertRuleDAO.listThresholdApps();
        await Promise.all(
          Array.from(
            {
              length: Math.max(
                1,
                Number(process.env.ALERT_SWEEPER_CONCURRENCY) || 8,
              ),
            },
            async () => {
              for (let app = apps.shift(); app; app = apps.shift()) {
                const { appId, projectId } = app;
                await evaluateThresholdRules(appId, projectId).catch((err) =>
                  console.error(`[alerting] app ${appId} sweep failed:`, err),
                );
              }
            },
          ),
        );
      } catch (err) {
        // Bun.cron treats a rejection as an unhandled rejection, which can
        // exit the process. The sweep must contain its own failures.
        console.error("[alerting] sweep failed:", err);
      }
    },
  ).unref();
}
