import { precompile } from "@ark/aot/unplugin";
import { cp, mkdir, rm } from "node:fs/promises";

const out = `${import.meta.dir}/.state/api`;
await rm(out, { recursive: true, force: true });
const bundle = await Bun.build({ entrypoints: ["./backend/index.ts"], outdir: out, target: "bun", external: ["crypto"], minify: { syntax: true }, define: { "process.env.NODE_ENV": "\"production\"" }, plugins: [precompile.bun()] });
if (!bundle.success) throw new AggregateError(bundle.logs, "Failed to bundle the backend");
await cp("db/migrations", `${out}/migrations`, { recursive: true });
await mkdir(`${out}/public`);
await mkdir(`${out}/assets`);
