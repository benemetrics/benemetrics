import { stateFile } from "./lib";

const browse = process.env.BROWSE ?? process.env.HOLD ?? "90";
const spawn = (script: string, env: Record<string, string> = {}) =>
  Bun.spawn(["bun", `${import.meta.dir}/${script}`], { env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" });

if (!process.argv.includes("--skip-up")) await spawn("up.ts").exited;
await Bun.write(stateFile("progress"), "{}");
await Bun.write(stateFile("run"), JSON.stringify({ startedAt: new Date().toISOString(), browse }));
const sampler = spawn("sample.ts", { DURATION: "86400" });
const load = spawn("load.ts");
const progress = async () => (await Bun.file(stateFile("progress")).json()) as { final?: boolean; done?: boolean };
while (!(await progress()).final && !(await progress()).done) await Bun.sleep(1000);
await spawn("browse.ts", { BROWSE: browse }).exited;
await load.exited;
console.log("load finished; waiting for the pipeline to drain");
await Bun.sleep(30000);
sampler.kill();
await spawn("report.ts").exited;
