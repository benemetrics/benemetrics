import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CapturedTransaction } from "./capture-listener";

const log = process.env.SELF_TRACKING_LOG ?? join(tmpdir(), "benemetrics-self-tracking.jsonl");

function summary(samples: [string, number][]) {
  return [...Map.groupBy(samples, ([name]) => name)].map(([name, rows]) => {
    const durations = rows.map(([, ms]) => ms).sort((a, b) => a - b);
    const at = (fraction: number) => durations[Math.min(durations.length - 1, Math.floor(durations.length * fraction))]!;
    return { name, count: durations.length, "p50 ms": +at(0.5).toFixed(1), "p95 ms": +at(0.95).toFixed(1) };
  });
}

const transactions = (await Bun.file(log).text())
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line) as CapturedTransaction);

console.log("[self-tracking] transactions");
console.table(summary(transactions.map((transaction) => [transaction.name, transaction.durationMs])));
console.log("[self-tracking] spans by op");
console.table(summary(transactions.flatMap((transaction) => transaction.spans.map((span) => [span.op, span.durationMs]))));
