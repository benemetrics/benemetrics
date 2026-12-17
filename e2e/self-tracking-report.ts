import type { CapturedTransaction } from "./capture-listener";

function summary(samples: [string, number][]) {
  return [...Map.groupBy(samples, ([name]) => name)].map(([name, rows]) => {
    const durations = rows.map(([, ms]) => ms).sort((a, b) => a - b);
    const at = (fraction: number) => durations[Math.min(durations.length - 1, Math.floor(durations.length * fraction))]!;
    return { name, count: durations.length, "p50 ms": +at(0.5).toFixed(1), "p95 ms": +at(0.95).toFixed(1) };
  });
}

const transactions = (await Bun.file(process.env.SELF_TRACKING_LOG!).text())
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line) as CapturedTransaction);

const backend = transactions.filter((transaction) => transaction.op === "http.server");
const browser = transactions.filter((transaction) => transaction.op !== "http.server");

console.log("[self-tracking] API transactions");
console.table(summary(backend.map((transaction) => [transaction.name, transaction.durationMs])));
console.log("[self-tracking] API spans by op");
console.table(summary(backend.flatMap((transaction) => transaction.spans.map((span) => [span.op, span.durationMs]))));
console.log("[self-tracking] browser transactions");
console.table(summary(browser.map((transaction) => [`${transaction.op} ${transaction.name}`, transaction.durationMs])));
