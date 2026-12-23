import { stateFile } from "./lib";

const duration = process.env.DURATION ?? "420";
const browse = process.env.BROWSE ?? "360";
const run = (script: string, env: Record<string, string> = {}) =>
  Bun.spawn(["bun", `${import.meta.dir}/${script}`], { env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" }).exited;

if (!process.argv.includes("--skip-up")) await run("up.ts");
await Bun.write(stateFile("run"), JSON.stringify({ startedAt: new Date().toISOString(), duration, browse }));
const sampler = run("sample.ts", { DURATION: duration });
const load = run("load.ts", { DURATION: duration });
await Bun.sleep(20000);
await run("browse.ts", { BROWSE: browse });
await load;
console.log("load finished; waiting for the pipeline to drain");
await Bun.sleep(30000);
await sampler;
await run("report.ts");
