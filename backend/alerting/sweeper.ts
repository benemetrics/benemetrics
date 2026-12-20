// The periodic threshold evaluator. `Bun.cron` schedules the next fire only
// after the callback settles. Correctness does not depend on a single leader
// (the cooldown claim is atomic); the Redis lock only keeps the other
// replicas from repeating the same ClickHouse queries in the same tick.

import { redis } from "bun";
import { keys } from "../cache";
import { isClickHouseCircuitOpen } from "clickhouse";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { aiConnectionDAO } from "db/dao/ai/connection";
import { appAiSettingsDAO } from "db/dao/ai/settings";
import { suggestBusyIssues } from "../issues/auto-suggest";
import { evaluateThresholdRules } from "./evaluation";
import { observability } from "../observability";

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

        const concurrency = Math.max(1, Number(process.env.ALERT_SWEEPER_CONCURRENCY) || 8);
        // A page of apps at a time, each page evaluated before the next.
        for (
          let apps = await alertRuleDAO.listThresholdApps();
          apps.length > 0;
          apps = await alertRuleDAO.listThresholdApps(apps.at(-1)!.appId)
        ) {
          const queue = apps.values();
          await Promise.all(
            Array.from(
              { length: concurrency },
              async () => {
                for (const { appId, projectId } of queue)
                  await evaluateThresholdRules(appId, projectId).catch((err) => {
                    console.error(`[alerting] app ${appId} sweep failed:`, err);
                    observability.report(err);
                  });
              },
            ),
          );
        }
        if (!(await aiConnectionDAO.find())) return;
        const deadline = AbortSignal.timeout(10_000);
        for (
          let apps = await appAiSettingsDAO.listAuto();
          apps.length > 0 && !deadline.aborted;
          apps = deadline.aborted ? [] : await appAiSettingsDAO.listAuto(apps.at(-1)!.appId)
        ) {
          const queue = apps.values();
          await Promise.all(
            Array.from({ length: concurrency }, async () => {
              for (const app of queue) {
                if (deadline.aborted) break;
                await suggestBusyIssues(app, deadline).catch((err) =>
                  console.error(`[ai] app ${app.appId} sweep failed:`, err),
                );
              }
            }),
          );
        }
      } catch (err) {
        // Bun.cron treats a rejection as an unhandled rejection, which can
        // exit the process. The sweep must contain its own failures.
        console.error("[alerting] sweep failed:", err);
        observability.report(err);
      }
    },
  ).unref();
}
