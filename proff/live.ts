import type { Frame } from "./bundle";
import { Generator } from "./data";
import { adminToken, baseUrl, readState } from "./lib";

const { sut, release } = await readState<any>("stacks");
const gen = new Generator(await readState<Frame[]>("frames"), release);
const base = baseUrl("sut");
const auth = { Authorization: `Bearer ${await adminToken()}` };
const seconds = Number(process.env.PHASE ?? 15);
const pct = (v: number[], p: number) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * p))] ?? 0;
const timed = async (url: string, init?: RequestInit) => {
  const t = performance.now();
  await fetch(url, init).then((r) => r.arrayBuffer()).catch(() => {});
  return performance.now() - t;
};

async function phase(name: string, openers: Array<() => Promise<void>>, signal: AbortController) {
  const probe: number[] = [];
  const ingest: number[] = [];
  const end = Date.now() + seconds * 1000;
  openers.forEach((o) => o().catch(() => {}));
  await Promise.all([
    (async () => { while (Date.now() < end) { probe.push(await timed(`${base}/api/projects/`, { headers: auth })); await Bun.sleep(50); } })(),
    (async () => { while (Date.now() < end) { ingest.push(await timed(`${base}/api/1/envelope/?sentry_key=${sut.web.publicKey}`, { method: "POST", body: gen.session() })); await Bun.sleep(50); } })(),
  ]);
  signal.abort();
  console.log(`| ${name} | ${probe.length} | ${Math.round(pct(probe, 0.5))} | ${Math.round(pct(probe, 0.95))} | ${Math.round(Math.max(...probe))} | ${Math.round(pct(ingest, 0.95))} | ${Math.round(Math.max(...ingest))} |`);
}

const stream = (path: string, signal: AbortSignal, holdMs?: number) => async () => {
  do {
    const local = new AbortController();
    const timer = holdMs ? setTimeout(() => local.abort(), holdMs) : undefined;
    signal.addEventListener("abort", () => local.abort());
    const response = await fetch(`${base}/api/apps/${sut.web.id}/${path}`, { headers: auth, signal: local.signal });
    const reader = response.body!.getReader();
    while (!(await reader.read()).done) {}
    clearTimeout(timer);
  } while (holdMs && !signal.aborted);
};

console.log("| phase | probes | probe p50 | probe p95 | probe max | ingest p95 | ingest max |\n|---|---|---|---|---|---|---|");
let c = new AbortController();
await phase("baseline", [], c);
for (const [name, path, n, hold] of [["5 events/live streams held", "events/live", 5, 0], ["5 issues/live streams held", "issues/live", 5, 0], ["events/live open+close every 400 ms x3", "events/live", 3, 400], ["issues/live open+close every 400 ms x3", "issues/live", 3, 400]] as const) {
  c = new AbortController();
  await phase(name, Array.from({ length: n }, () => stream(path, c.signal, hold || undefined)), c);
}
