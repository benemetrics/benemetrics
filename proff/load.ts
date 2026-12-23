import type { Frame } from "./bundle";
import { BUCKETS, type Init, type StageResult } from "./load-worker";
import { readState, stateFile } from "./lib";

if (!process.env.BUN_CONFIG_MAX_HTTP_REQUESTS) {
  const child = Bun.spawn(["bun", import.meta.path], { env: { ...process.env, BUN_CONFIG_MAX_HTTP_REQUESTS: "65535" }, stdout: "inherit", stderr: "inherit" });
  process.exit(await child.exited);
}

const stages = (process.env.STAGES ?? "20,200,1000,2500,5000,10000,20000").split(",").map(Number);
const stageSeconds = Number(process.env.STAGE_SECONDS ?? 20);
const holdSeconds = Number(process.env.HOLD ?? 90);
const workers = Number(process.env.WORKERS ?? Math.min(6, Math.max(1, Math.ceil(Math.max(...stages) / 3000))));
const { release, ingestUrl, sut } = await readState<{ release: string; ingestUrl: string; sut: Record<"web" | "api" | "ops", { publicKey: string }> }>("stacks");
const frames = await readState<Frame[]>("frames");

const pool = Array.from({ length: workers }, () => new Worker(new URL("./load-worker.ts", import.meta.url)));
const next = (worker: Worker) => new Promise<unknown>((resolve) => worker.addEventListener("message", (event) => resolve(event.data), { once: true }));
await Promise.all(pool.map((worker, index) => {
  const ready = next(worker);
  worker.postMessage({ init: { index, frames, release, base: `${ingestUrl}/api/1`, keys: { web: sut.web.publicKey, api: sut.api.publicKey, ops: sut.ops.publicKey }, cap: 600 } satisfies Init });
  return ready;
}));

const percentile = (hist: number[], p: number) => {
  const total = hist.reduce((a, b) => a + b, 0);
  let seen = 0;
  for (let i = 0; i < BUCKETS; i++) if ((seen += hist[i]!) >= total * p) return Math.round(1.08 ** i);
  return 0;
};
const sum = (arrays: number[][]) => Array.from({ length: BUCKETS }, (_, i) => arrays.reduce((a, h) => a + (h[i] ?? 0), 0));

const startedAtMs = Date.now();
const results = [];
const plan = stages.map((rps, i) => ({ rps, seconds: i === stages.length - 1 ? stageSeconds + holdSeconds : stageSeconds }));
for (const [index, { rps, seconds }] of plan.entries()) {
  await Bun.write(stateFile("progress"), JSON.stringify({ target: rps, final: index === plan.length - 1 }));
  const from = Date.now();
  const parts = (await Promise.all(pool.map((worker) => { const done = next(worker) as Promise<StageResult>; worker.postMessage({ rps: rps / workers, seconds }); return done; })));
  const status: Record<string, number> = {};
  for (const part of parts) for (const [k, v] of Object.entries(part.status)) status[k] = (status[k] ?? 0) + v;
  const kinds = Object.fromEntries([...new Set(parts.flatMap((p) => Object.keys(p.kinds)))].map((kind) => {
    const rows = parts.flatMap((p) => (p.kinds[kind] ? [p.kinds[kind]!] : []));
    const hist = sum(rows.map((r) => r.hist));
    return [kind, { n: rows.reduce((a, r) => a + r.n, 0), failed: rows.reduce((a, r) => a + r.failed, 0), p50: percentile(hist, 0.5), p95: percentile(hist, 0.95), p99: percentile(hist, 0.99), max: Math.round(Math.max(...rows.map((r) => r.max))) }];
  }));
  const hist = sum(parts.flatMap((p) => Object.values(p.kinds).map((k) => k.hist)));
  const completed = Object.values(status).reduce((a, b) => a + b, 0);
  const ok = status["200"] ?? 0;
  const timeline = Array.from({ length: seconds }, (_, s) => ({ n: parts.reduce((a, p) => a + p.seconds[s]!.n, 0), failed: parts.reduce((a, p) => a + p.seconds[s]!.failed, 0), max: Math.round(Math.max(...parts.map((p) => p.seconds[s]!.max))) }));
  const row = { target: rps, seconds, from, to: Date.now(), sent: parts.reduce((a, p) => a + p.sent, 0), skippedByClient: parts.reduce((a, p) => a + p.skipped, 0), completed, ok, okRps: +(ok / seconds).toFixed(1), status, p50: percentile(hist, 0.5), p95: percentile(hist, 0.95), p99: percentile(hist, 0.99), max: Math.round(Math.max(...Object.values(kinds).map((k) => k.max))), kinds, worstSeconds: [...timeline.entries()].sort((a, b) => b[1].max - a[1].max).slice(0, 5).map(([s, v]) => ({ second: s, max: v.max, failed: v.failed })) };
  results.push(row);
  console.log(`target ${String(rps).padStart(6)} rps  ok ${String(row.okRps).padStart(8)} rps  skipped ${row.skippedByClient}  p50 ${row.p50} p95 ${row.p95} p99 ${row.p99} max ${row.max} ms  status ${JSON.stringify(status)}`);
}
pool.forEach((worker) => worker.terminate());
await Bun.write(stateFile("load"), JSON.stringify({ startedAtMs, workers, stageSeconds, holdSeconds, stages: results }, null, 2));
await Bun.write(stateFile("progress"), JSON.stringify({ done: true }));
process.exit(0);
