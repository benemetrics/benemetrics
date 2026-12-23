import { $ } from "bun";
import { PORTS, PROJECT, clickhouse, stateFile } from "./lib";

const seconds = Number(process.env.DURATION ?? 300) + 60;
const out = stateFile("samples").replace(".json", ".jsonl");
await Bun.write(out, "");
const end = Date.now() + seconds * 1000;
const toBytes = (value: string) => {
  const [, n, unit] = /([\d.]+)\s*([KMG]?i?B)/.exec(value) ?? [];
  return Number(n) * ({ B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, kB: 1000, MB: 1000 ** 2, GB: 1000 ** 3 }[unit!] ?? 1);
};

while (Date.now() < end) {
  const pressure = /full avg10=\S+ avg60=\S+ avg300=\S+ total=(\d+)/.exec(await Bun.file("/proc/pressure/io").text());
  const [stats, jsz, parts] = await Promise.all([
    $`docker stats --no-stream --format ${"{{json .}}"} ${(await $`docker ps --filter label=com.docker.compose.project=${PROJECT} --format ${"{{.Names}}"}`.text()).trim().split("\n")}`.text(),
    fetch(`http://localhost:${PORTS.natsMonitor}/jsz?streams=true&consumers=true`).then((r) => r.json() as Promise<any>).catch(() => null),
    clickhouse("select table, count() parts, sum(rows) rows from system.parts where active and database = 'default' group by table").catch(() => []),
  ]);
  const byName = new Map<string, { name: string; cpu: number; mem: number }>();
  for (const line of stats.trim().split("\n")) {
    const s = JSON.parse(line);
    const name = s.Name.replace(`${PROJECT}-`, "").replace(/-\d+$/, "");
    const row = byName.get(name) ?? { name, cpu: 0, mem: 0 };
    byName.set(name, { name, cpu: row.cpu + parseFloat(s.CPUPerc), mem: row.mem + toBytes(s.MemUsage.split("/")[0]) });
  }
  const containers = [...byName.values()];
  const streams = (jsz?.account_details?.[0]?.stream_detail ?? []).map((s: any) => ({
    stream: s.name,
    messages: s.state.messages,
    bytes: s.state.bytes,
    consumers: (s.consumer_detail ?? []).map((c: any) => ({ name: c.name, pending: c.num_pending, ackPending: c.num_ack_pending, redelivered: c.num_redelivered })),
  }));
  await Bun.write(out, (await Bun.file(out).text()) + JSON.stringify({ t: Date.now(), ioFullUs: Number(pressure?.[1] ?? 0), containers, streams, parts }) + "\n");
  await Bun.sleep(2000);
}
