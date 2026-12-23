import type { Frame } from "./bundle";
import { Generator } from "./data";
import { STACKS, readState, stateFile } from "./lib";

interface Stacks {
  release: string;
  sut: Record<"web" | "api" | "ops", { publicKey: string }>;
}

const rps = Number(process.env.RPS ?? 20);
const seconds = Number(process.env.DURATION ?? 300);
const { release, sut } = await readState<Stacks>("stacks");
const gen = new Generator(await readState<Frame[]>("frames"), release);
const base = `http://localhost:${STACKS.sut.backend}/api/1`;
const replays: string[] = [];

type Kind = "web.error" | "web.transaction" | "api.transaction" | "api.error" | "session" | "replay" | "ops.logs";
const kinds: Array<[Kind, number]> = [["web.error", 25], ["web.transaction", 25], ["api.transaction", 25], ["api.error", 5], ["session", 12], ["replay", 3], ["ops.logs", 5]];
const total = kinds.reduce((sum, [, weight]) => sum + weight, 0);
const draw = (): Kind => {
  let n = Math.random() * total;
  for (const [kind, weight] of kinds) if ((n -= weight) < 0) return kind;
  return "session";
};

const stats = new Map<Kind, { n: number; failed: number; ms: number[]; bytes: number }>();
const send = async (kind: Kind) => {
  let key = sut.web.publicKey;
  let path = "envelope/";
  let body: string;
  let type = "application/x-sentry-envelope";
  if (kind === "web.error") body = gen.webError(replays.length && Math.random() < 0.2 ? replays[Math.floor(Math.random() * replays.length)]! : null);
  else if (kind === "web.transaction") body = gen.webTransaction();
  else if (kind === "session") body = gen.session();
  else if (kind === "replay") {
    const id = crypto.randomUUID();
    replays.push(id);
    body = gen.replay(id, 0);
  } else if (kind === "api.transaction") (key = sut.api.publicKey), (body = gen.apiTransaction());
  else if (kind === "api.error") (key = sut.api.publicKey), (body = gen.apiError());
  else (key = sut.ops.publicKey), (path = "otlp/v1/logs"), (type = "application/json"), (body = gen.otlpLogs());
  const entry = stats.get(kind) ?? { n: 0, failed: 0, ms: [], bytes: 0 };
  stats.set(kind, entry);
  const start = performance.now();
  try {
    const response = await fetch(`${base}/${path}?sentry_key=${key}`, { method: "POST", headers: { "Content-Type": type }, body });
    await response.arrayBuffer();
    if (!response.ok) entry.failed++;
  } catch {
    entry.failed++;
  }
  entry.n++;
  entry.bytes += body.length;
  const took = performance.now() - start;
  entry.ms.push(took);
  const second = Math.floor((start - started) / 1000);
  const slot = timeline.get(second) ?? { n: 0, max: 0 };
  timeline.set(second, { n: slot.n + 1, max: Math.max(slot.max, took) });
};

const pct = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] ?? 0;
const summary = () => Object.fromEntries([...stats].map(([kind, s]) => [kind, { n: s.n, failed: s.failed, p50: Math.round(pct(s.ms, 0.5)), p95: Math.round(pct(s.ms, 0.95)), p99: Math.round(pct(s.ms, 0.99)), max: Math.round(Math.max(...s.ms)), kb: Math.round(s.bytes / 1024) }]));

const startedAtMs = Date.now();
const timeline = new Map<number, { n: number; max: number }>();
let lagMax = 0;
let lagOver250 = 0;
const started = performance.now();
let sent = 0;
const pending = new Set<Promise<void>>();
let lastReport = started;
while (performance.now() - started < seconds * 1000) {
  const due = Math.floor(((performance.now() - started) / 1000) * rps);
  while (sent < due) {
    sent++;
    const job = send(draw()).finally(() => pending.delete(job));
    pending.add(job);
  }
  if (performance.now() - lastReport > 30000) {
    lastReport = performance.now();
    console.log(`${Math.round((lastReport - started) / 1000)}s sent=${sent} inflight=${pending.size}`, JSON.stringify(Object.fromEntries(Object.entries(summary()).map(([k, v]) => [k, `${v.p50}/${v.p95}ms f${v.failed}`]))));
  }
  const before = performance.now();
  await Bun.sleep(5);
  const lag = performance.now() - before - 5;
  lagMax = Math.max(lagMax, lag);
  if (lag > 250) lagOver250++;
}
await Promise.all(pending);
const elapsed = (performance.now() - started) / 1000;
const result = { startedAtMs, rps, seconds: Math.round(elapsed), sent, achievedRps: +(sent / elapsed).toFixed(2), clientLoopLagMaxMs: Math.round(lagMax), clientLoopLagOver250ms: lagOver250, slowSeconds: [...timeline].filter(([, v]) => v.max > 1000).map(([second, v]) => ({ second, max: Math.round(v.max) })), kinds: summary() };
await Bun.write(stateFile("load"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
