import type { Frame } from "./bundle";
import { Generator } from "./data";
import { adminToken, api, baseUrl, readState } from "./lib";

const { sut, release } = await readState<any>("stacks");
const gen = new Generator(await readState<Frame[]>("frames"), release);
const base = baseUrl("sut");
const token = await adminToken();
const auth = { Authorization: `Bearer ${token}` };
const app = sut.web.id;
const issue = (await api<any>("sut", "GET", `/apps/${app}/issues?sort=frequent&limit=5`)).data[0].id;
const event = (await api<any>("sut", "GET", `/apps/${app}/events?limit=1`)).data[0].id;
const phaseSeconds = Number(process.env.PHASE ?? 15);

const routes: Record<string, string> = {
  releases: `/apps/${app}/releases?limit=50`,
  issues: `/apps/${app}/issues?sort=frequent&limit=50`,
  "issues/:id": `/apps/${app}/issues/${issue}`,
  "metrics/breakdown": `/apps/${app}/metrics/breakdown?metric=lcp&dimension=transaction`,
  "metrics/stats": `/apps/${app}/metrics/stats?metric=lcp`,
  events: `/apps/${app}/events?limit=50`,
  "events/:id": `/apps/${app}/events/${event}`,
  "projects/:id/releases": `/projects/${sut.web.projectId}/releases`,
  rules: `/apps/${app}/rules`,
  "html page": `!/projects/${sut.web.projectId}/apps/${app}`,
  "assets main.js": "!/assets/main.js",
};

const pct = (v: number[], p: number) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * p))] ?? 0;
async function timed(url: string, init?: RequestInit) {
  const t = performance.now();
  await fetch(url, init).then((r) => r.arrayBuffer()).catch(() => {});
  return performance.now() - t;
}

async function phase(name: string, path?: string) {
  const probe: number[] = [];
  const ingest: number[] = [];
  const own: number[] = [];
  const end = Date.now() + phaseSeconds * 1000;
  const loops = [
    (async () => { while (Date.now() < end) { probe.push(await timed(`${base}/api/projects/`, { headers: auth })); await Bun.sleep(50); } })(),
    (async () => { while (Date.now() < end) { ingest.push(await timed(`${base}/api/1/envelope/?sentry_key=${sut.web.publicKey}`, { method: "POST", body: gen.session() })); await Bun.sleep(50); } })(),
    ...(path ? [0, 1].map(async () => { while (Date.now() < end) (own.push(await timed(path.startsWith("!") ? `${base}${path.slice(1)}` : `${base}/api${path}`, { headers: auth })), await Bun.sleep(5)); }) : []),
  ];
  await Promise.all(loops);
  const row = { phase: name, probeP50: Math.round(pct(probe, 0.5)), probeP95: Math.round(pct(probe, 0.95)), probeMax: Math.round(Math.max(...probe)), ingestP95: Math.round(pct(ingest, 0.95)), ingestMax: Math.round(Math.max(...ingest)), ownN: own.length, ownP50: Math.round(pct(own, 0.5)), ownMax: Math.round(Math.max(...own, 0)) };
  console.log(JSON.stringify(row));
  return row;
}

const rows = [await phase("baseline")];
for (const [name, path] of Object.entries(routes)) rows.push(await phase(name, path));
console.log("| phase | probe p50 | probe p95 | probe max | ingest p95 | ingest max | route calls | route p50 | route max |\n|---|---|---|---|---|---|---|---|---|");
for (const r of rows) console.log(`| ${r.phase} | ${r.probeP50} | ${r.probeP95} | ${r.probeMax} | ${r.ingestP95} | ${r.ingestMax} | ${r.ownN} | ${r.ownP50} | ${r.ownMax} |`);
