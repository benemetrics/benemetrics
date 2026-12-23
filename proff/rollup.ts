const prof = await Bun.file(process.argv[2]!).json();
const nodes = new Map<number, any>(prof.nodes.map((n: any) => [n.id, n]));
const parent = new Map<number, number>();
for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const rules: [string, RegExp][] = [
  ["arktype validation", /@ark\/|arktype|backend\/protocol\/valid/],
  ["symbolication (source maps)", /backend\/source-maps|trace-mapping/],
  ["drizzle/postgres", /drizzle-orm|postgres|\/pg\//],
  ["nats-bucket + nats client", /nats-bucket|@nats-io/],
  ["cache.ts (valkey)", /backend\/cache|redis|valkey/],
  ["envelope parse", /domain\/envelope/],
  ["ingest-limits body read", /ingest-limits/],
  ["domain/ingest", /domain\/ingest|domain\/otlp|domain\/.*log/],
  ["react SSR (health check)", /react-dom/],
  ["elysia/http", /elysia|node:http|internal:streams/],
];
const total = new Map<string, number>();
let all = 0;
const dt: number[] = prof.timeDeltas;
prof.samples.forEach((id: number, i: number) => {
  const w = dt[i] ?? 1000;
  all += w;
  let cat = "other / idle / native";
  for (let cur: number | undefined = id; cur !== undefined; cur = parent.get(cur)) {
    const cf = nodes.get(cur).callFrame;
    const loc = `${cf.url}:${cf.functionName}`;
    if (cf.functionName === "(idle)" || cf.functionName === "(program)") { cat = "idle/program"; break; }
    const hit = rules.find(([, r]) => r.test(loc));
    if (hit) { cat = hit[0]; break; }
  }
  total.set(cat, (total.get(cat) ?? 0) + w);
});
console.log("total busy+idle s", (all / 1e6).toFixed(1));
for (const [k, v] of [...total].sort((a, b) => b[1] - a[1])) console.log(((v / all) * 100).toFixed(1).padStart(5) + "%", (v / 1e6).toFixed(1).padStart(6) + "s", k);
