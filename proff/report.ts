import { $ } from "bun";
import { PROJECT, api, clickhouse, readState, stateFile } from "./lib";

interface Span { op?: string; description?: string; start_timestamp: number; timestamp: number; data?: Record<string, unknown> }
interface Tx { transaction: string; start_timestamp: number; timestamp: number; spans?: Span[]; measurements?: Record<string, { value: number }>; contexts?: { trace?: { op?: string; data?: Record<string, unknown> } } }

const stacks = await readState<any>("stacks");
const load = await readState<any>("load").catch(() => null);
const browse = await readState<any>("browse").catch(() => null);
const run = await readState<any>("run").catch(() => null);
const samples = (await Bun.file(stateFile("samples").replace(".json", ".jsonl")).text().catch(() => "")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

const pct = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] ?? 0;
const ms = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)}`;
const table = (head: string[], rows: Array<Array<string | number>>) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
const norm = (sql: string) => sql.replace(/\s+/g, " ").replace(/\$\d+/g, "$n").replace(/\{[a-zA-Z]+:[^}]+\}/g, "{p}").replace(/\(\$n(, \$n)+\)/g, "($n…)").trim();

async function transactions(app: string) {
  const found: Tx[] = [];
  let before = "";
  let cursor = "";
  for (let page = 0; page < 150; page++) {
    const { data } = await api<{ data: Array<{ id: string; receivedAt: string; envelopeItems: string }> }>("GET", `/apps/${app}/events?limit=200${cursor ? `&cursor=${cursor}&before=${encodeURIComponent(before)}` : ""}`);
    for (const row of data) {
      const tx = (JSON.parse(row.envelopeItems) as Array<{ payload: Tx; header: { type: string } }>).find((i) => i.header.type === "transaction")?.payload;
      if (tx) found.push(tx);
    }
    if (data.length < 200) break;
    ({ id: cursor, receivedAt: before } = data.at(-1)!);
  }
  return found;
}
const dur = (t: { start_timestamp: number; timestamp: number }) => (t.timestamp - t.start_timestamp) * 1000;
const kind = (s: Span) => (s.op === "db" ? String(s.data?.["db.system"] ?? "db") : (s.op ?? "other").split(".")[0]!);

const out: string[] = [];
const findings: string[] = [];

out.push(`# Stress test report\n\nRelease \`${stacks.release}\` · run started ${run?.startedAt ?? "?"} · ${load ? `ramp ${load.stages.map((st: any) => st.target).join(" → ")} rps, ${load.workers} workers` : "no load result"}\n`);

if (load) {
  out.push("## 1. Ingest (client side)\n");
  out.push(table(["target rps", "seconds", "ok rps", "not sent (client cap)", "p50 ms", "p95 ms", "p99 ms", "max ms", "status codes"], load.stages.map((st: any) => [st.target, st.seconds, st.okRps, st.skippedByClient, st.p50, st.p95, st.p99, st.max, Object.entries(st.status).map(([k, v]) => `${k}: ${v}`).join(", ")])));
  const busy = ["backend", "lb", "clickhouse", "nats", "postgres", "rustfs", "consumer"];
  out.push("\nAverage CPU per stage, in percent of one core (backend is the sum of its replicas), to show which component saturates first:\n");
  out.push(table(["target rps", ...busy], load.stages.map((st: any) => {
    const inside = samples.filter((s) => s.t >= st.from && s.t <= st.to);
    return [st.target, ...busy.map((n) => ms(inside.reduce((a: number, s: any) => a + (s.containers.find((c: any) => c.name === n)?.cpu ?? 0), 0) / Math.max(1, inside.length)))];
  })));
  const last = load.stages.at(-1);
  out.push(`\nPer kind at the last stage (${last.target} rps):\n`);
  out.push(table(["kind", "n", "failed", "p50 ms", "p95 ms", "p99 ms", "max ms"], Object.entries<any>(last.kinds).map(([k, v]) => [k, v.n, v.failed, v.p50, v.p95, v.p99, v.max])));
  const healthy = load.stages.filter((st: any) => st.okRps >= st.target * 0.95 && st.p99 < 1000);
  const ceiling = healthy.at(-1)?.target ?? 0;
  out.push(`\nHighest stage served in full (at least 95% accepted, p99 under 1 s): **${ceiling} rps**. Target of the last stage: ${last.target} rps, accepted ${last.okRps} rps.`);
  if (ceiling < last.target) findings.push(`ingest holds up to ${ceiling} rps; at ${last.target} rps it accepted ${last.okRps} rps (${Object.entries(last.status).map(([k, v]) => `${k}: ${v}`).join(", ")})`);
  for (const st of load.stages) if (st.skippedByClient) findings.push(`at ${st.target} rps the load generator held ${st.skippedByClient} requests back because ${load.workers} workers reached their in-flight cap: the server was no longer answering`);
}

const server = await transactions(stacks.self.backend.id);
const byRoute = new Map<string, Tx[]>();
for (const t of server) byRoute.set(t.transaction, [...(byRoute.get(t.transaction) ?? []), t]);
out.push(`\n## 2. Server routes (the stack's own traces, read back through its events API, ${server.length} requests)\n`);
const routeRows = [...byRoute].map(([name, txs]) => {
  const d = txs.map(dur);
  const spans = txs.flatMap((t) => t.spans ?? []);
  const share = new Map<string, number>();
  for (const s of spans.filter((s) => s.op !== "cache.get")) share.set(kind(s), (share.get(kind(s)) ?? 0) + (s.timestamp - s.start_timestamp) * 1000);
  const total = d.reduce((a, b) => a + b, 0);
  const repeats = Math.max(0, ...txs.map((t) => Math.max(0, ...Object.values(Object.groupBy(t.spans ?? [], (s) => norm(s.description ?? ""))).map((g) => g?.length ?? 0))));
  return { name, n: txs.length, p50: pct(d, 0.5), p95: pct(d, 0.95), max: Math.max(...d), total, spans: Math.round(spans.length / txs.length), repeats, share: [...share].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${Math.round((v / total) * 100)}%`).join(", ") };
}).sort((a, b) => b.total - a.total);
out.push(table(["route", "n", "p50 ms", "p95 ms", "max ms", "total s", "spans/req", "max repeat", "time in"], routeRows.map((r) => [r.name, r.n, ms(r.p50), ms(r.p95), ms(r.max), (r.total / 1000).toFixed(1), r.spans, r.repeats, r.share])));
for (const r of routeRows) {
  if (r.p95 > 300) findings.push(`route \`${r.name}\`: p95 ${ms(r.p95)} ms over ${r.n} requests (${r.share})`);
  if (r.repeats >= 5) findings.push(`route \`${r.name}\`: the same statement runs up to ${r.repeats}× in one request (possible N+1)`);
}

const spanStats = new Map<string, { kind: string; d: number[]; routes: Set<string> }>();
for (const t of server) for (const s of t.spans ?? []) {
  const key = `${kind(s)}|${norm(s.description ?? "").slice(0, 220)}`;
  const e = spanStats.get(key) ?? { kind: kind(s), d: [], routes: new Set() };
  e.d.push((s.timestamp - s.start_timestamp) * 1000);
  e.routes.add(t.transaction);
  spanStats.set(key, e);
}
const spanRows = [...spanStats].filter(([, e]) => e.kind !== "cache").map(([key, e]) => ({ key, ...e, total: e.d.reduce((a, b) => a + b, 0) })).sort((a, b) => b.total - a.total);
out.push("\n## 3. Slowest operations inside requests (by total time)\n");
out.push(table(["kind", "calls", "total s", "p50 ms", "p95 ms", "max ms", "routes", "statement"], spanRows.slice(0, 25).map((r) => [r.kind, r.d.length, (r.total / 1000).toFixed(2), ms(pct(r.d, 0.5)), ms(pct(r.d, 0.95)), ms(Math.max(...r.d)), r.routes.size, `\`${r.key.split("|")[1]!.replace(/\|/g, "\\|").slice(0, 110)}\``])));
for (const r of spanRows.filter((r) => pct(r.d, 0.95) > 100).slice(0, 8)) findings.push(`${r.kind} operation p95 ${ms(pct(r.d, 0.95))} ms (${r.d.length} calls): \`${r.key.split("|")[1]!.slice(0, 100)}\``);

const client = await transactions(stacks.self.frontend.id);
out.push(`\n## 4. Browser (self-tracking of the UI, ${client.length} transactions)\n`);
const byPage = new Map<string, Tx[]>();
for (const t of client) byPage.set(`${t.contexts?.trace?.op} ${t.transaction}`, [...(byPage.get(`${t.contexts?.trace?.op} ${t.transaction}`) ?? []), t]);
const metric = (txs: Tx[], k: string) => pct(txs.flatMap((t) => (t.measurements?.[k] ? [t.measurements[k]!.value] : [])), 0.75);
out.push(table(["transaction", "n", "p75 duration ms", "p75 LCP ms", "p75 FCP ms", "p75 TTFB ms"], [...byPage].sort((a, b) => b[1].length - a[1].length).slice(0, 20).map(([k, txs]) => [k, txs.length, ms(pct(txs.map(dur), 0.75)), ms(metric(txs, "lcp")), ms(metric(txs, "fcp")), ms(metric(txs, "ttfb"))])));

if (browse) {
  out.push(`\n## 5. Page loads driven by the browsing script (data ready = last API response of the page, from navigation start) (${browse.visits.length} loads in ${browse.rounds} rounds)\n`);
  const pages = Object.entries(Object.groupBy(browse.visits as Array<{ page: string; readyMs: number; fcpMs: number }>, (v) => v.page));
  out.push(table(["page", "loads", "p50 data ready ms", "max data ready ms", "p50 FCP ms"], pages.map(([page, v]) => [page, v!.length, ms(pct(v!.map((x) => x.readyMs), 0.5)), ms(Math.max(...v!.map((x) => x.readyMs))), ms(pct(v!.map((x) => x.fcpMs), 0.5))])));
  const calls = Object.entries(Object.groupBy((browse.visits as Array<{ requests: Array<{ url: string; ms: number }> }>).flatMap((v) => v.requests), (r) => r.url));
  out.push("\nSlowest API calls seen by the browser:\n");
  out.push(table(["call", "n", "p50 ms", "p95 ms", "max ms"], calls.map(([url, r]) => ({ url, d: r!.map((x) => x.ms) })).sort((a, b) => pct(b.d, 0.95) - pct(a.d, 0.95)).slice(0, 12).map((r) => [`\`${r.url}\``, r.d.length, ms(pct(r.d, 0.5)), ms(pct(r.d, 0.95)), ms(Math.max(...r.d))])));
}

out.push("\n## 6. Resources of the stack under test\n");
const names = [...new Set(samples.flatMap((s) => s.containers.map((c: any) => c.name)))];
out.push(table(["container", "cpu avg %", "cpu peak %", "mem avg MiB", "mem peak MiB"], names.map((n) => {
  const rows = samples.flatMap((s) => s.containers.filter((c: any) => c.name === n));
  return [n, ms(rows.reduce((a: number, c: any) => a + c.cpu, 0) / rows.length), ms(Math.max(...rows.map((c: any) => c.cpu))), ms(rows.reduce((a: number, c: any) => a + c.mem, 0) / rows.length / 2 ** 20), ms(Math.max(...rows.map((c: any) => c.mem)) / 2 ** 20)];
})));
const stalls = samples.slice(1).map((s, i) => (s.ioFullUs - samples[i].ioFullUs) / 1000);
out.push(`\nHost I/O pressure (/proc/pressure/io, "full": every runnable task blocked on I/O): ${stalls.filter((x) => x > 500).length} of ${stalls.length} two-second windows had more than 0.5 s of full stall, worst ${Math.round(Math.max(0, ...stalls))} ms.`);
if (stalls.filter((x) => x > 500).length > stalls.length * 0.05) findings.push(`the host disk stalled every task for over 0.5 s in ${stalls.filter((x) => x > 500).length} of ${stalls.length} sample windows: fsync-bound components (NATS JetStream, Postgres, ClickHouse) and ingest acks stall with it`);
out.push("\nCPU throttling by the container limit (cumulative since start):\n");
const throttle = await Promise.all(["backend", "clickhouse", "postgres", "consumer", "valkey"].map(async (n): Promise<(string | number)[]> => {
  const text = await $`docker exec ${`${PROJECT}-${n}-1`} cat /sys/fs/cgroup/cpu.stat /sys/fs/cgroup/cpu.max`.text().catch(() => "");
  const get = (k: string) => Number(new RegExp(`${k} (\\d+)`).exec(text)?.[1] ?? 0);
  return [n, text.trim().split("\n").at(-1) || "?", get("nr_throttled"), get("nr_periods"), Math.round(get("throttled_usec") / 1e6)];
}));
out.push(table(["container", "cpu.max", "throttled periods", "periods", "throttled s"], throttle));
for (const [n, , t, p] of throttle) if (Number(p) && Number(t) / Number(p) > 0.1) findings.push(`${n} was CPU-throttled in ${Math.round((Number(t) / Number(p)) * 100)}% of periods by its container limit`);
const pending = new Map<string, number>();
for (const s of samples) for (const st of s.streams.filter((x: any) => x.stream !== "LIVE")) for (const c of st.consumers) pending.set(`${st.stream}/${c.name}`, Math.max(pending.get(`${st.stream}/${c.name}`) ?? 0, c.pending + c.ackPending));
out.push("\nPeak NATS consumer backlog (pending + unacked):\n");
out.push(table(["consumer", "peak messages"], [...pending].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, v])));
for (const [k, v] of pending) if (v > 500) findings.push(`NATS consumer \`${k}\` peaked at ${v} undelivered messages`);
const partPeak = new Map<string, number>();
for (const s of samples) for (const p of s.parts) partPeak.set(p.table, Math.max(partPeak.get(p.table) ?? 0, Number(p.parts)));
out.push("\nPeak active ClickHouse parts per table:\n");
out.push(table(["table", "peak parts"], [...partPeak].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => [k, v])));
for (const [k, v] of partPeak) if (v > 100) findings.push(`ClickHouse table \`${k}\` reached ${v} active parts (merge pressure)`);

await clickhouse("system flush logs").catch(() => {});
const queries = await clickhouse<any>(`select normalized_query_hash h, any(substring(replaceRegexpAll(query, '\\\\s+', ' '), 1, 160)) q, count() n, round(sum(query_duration_ms)) total_ms, round(quantile(0.95)(query_duration_ms)) p95, round(max(query_duration_ms)) max_ms, round(avg(read_rows)) read_rows, round(max(memory_usage)/1048576) mem_mb from system.query_log where type = 'QueryFinish' and event_time > now() - interval 30 minute and query_kind in ('Select', 'Insert') and query not like '%system.%' and query not like '%clickhouse_migrations%' and user = 'default' group by h order by total_ms desc limit 15`).catch((error) => (console.error(String(error).slice(0, 300)), []));
out.push("\n## 7. ClickHouse queries of the stack under test (by total time)\n");
out.push(table(["calls", "total ms", "p95 ms", "max ms", "avg rows read", "peak mem MiB", "query"], queries.map((q) => [q.n, q.total_ms, q.p95, q.max_ms, q.read_rows, q.mem_mb, `\`${String(q.q).replace(/\|/g, "\\|")}\``])));

await clickhouse("system flush logs").catch(() => {});
const background = await clickhouse<any>(`select n.table table, n.parts parts, n.avg_rows avg_rows, m.merges merges, m.merge_s merge_s, m.rows_merged rows_merged, r.rows live_rows from (select table, count() parts, round(avg(rows)) avg_rows from system.part_log where event_type = 'NewPart' and database = 'default' and event_time > now() - interval 60 minute group by table) n left join (select table, count() merges, round(sum(duration_ms) / 1000, 1) merge_s, sum(read_rows) rows_merged from system.part_log where event_type = 'MergeParts' and database = 'default' and event_time > now() - interval 60 minute group by table) m on m.table = n.table left join (select table, sum(rows) rows from system.parts where active and database = 'default' group by table) r on r.table = n.table where n.table like 'benemetrics%' order by n.parts desc`).catch((error) => (console.error(String(error).slice(0, 300)), []));
out.push("\n## 8. ClickHouse background work of the stack under test\n");
out.push(table(["table", "new parts", "avg rows per part", "merges", "merge time s", "rows rewritten by merges", "rows kept", "rewrite factor"], background.map((b) => [b.table, b.parts, b.avg_rows, b.merges ?? 0, b.merge_s ?? 0, b.rows_merged ?? 0, b.live_rows ?? 0, Number(b.live_rows) ? `${Math.round(Number(b.rows_merged ?? 0) / Number(b.live_rows))}×` : "-"])));
for (const b of background) if (Number(b.avg_rows) < 100 && Number(b.parts) > 600) findings.push(`ClickHouse \`${b.table}\`: ${b.parts} parts of ${b.avg_rows} rows on average, then ${b.merges ?? 0} merges that rewrote ${b.rows_merged ?? 0} rows to keep ${b.live_rows} (${Math.round(Number(b.rows_merged ?? 0) / Number(b.live_rows))}×)`);

out.push("\n## Automatic findings\n");
out.push(findings.length ? findings.map((f) => `- ${f}`).join("\n") : "- none above the thresholds (route p95 300 ms, operation p95 100 ms, 5 repeated statements, 500 queued messages, 100 parts)");
const text = out.join("\n");
await Bun.write(`${import.meta.dir}/reports/latest.md`, text);
console.log(text);
