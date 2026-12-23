import { $ } from "bun";
import { PROJECT, stateFile } from "./lib";

const stat = process.env.PROFF_CPU_STAT_CMD ?? `docker exec ${PROJECT}-backend-1 cat /sys/fs/cgroup/cpu.stat`;
const cpu = async () => Number(/usage_usec (\d+)/.exec(await $`sh -c ${stat}`.text())![1]);

for (const rps of (process.env.RATES ?? "1000,4000").split(",")) {
  const before = await cpu();
  await Bun.spawn(["bun", `${import.meta.dir}/load.ts`], { env: { ...process.env, STAGES: rps, STAGE_SECONDS: process.env.SECONDS ?? "30", HOLD: "0" }, stdout: "ignore" }).exited;
  const used = (await cpu()) - before;
  const [stage] = (await Bun.file(stateFile("load")).json()).stages;
  console.log(`${rps} rps target: accepted ${stage.okRps} rps, p50 ${stage.p50} ms, p99 ${stage.p99} ms, API CPU ${(used / stage.ok).toFixed(0)} µs per accepted request`);
}
