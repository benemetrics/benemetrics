import { precompile } from "@ark/aot/unplugin";
import { cp, rm } from "node:fs/promises";
import { basename } from "node:path";

process.env.NODE_ENV = "production";
await rm("dist", { recursive: true, force: true });
await import("../frontend/build");

// Bundle first so both executables can use the existing paths relative to
// their entrypoint for migrations and static files.
const bundle = await Bun.build({
  entrypoints: ["./backend/index.ts", "./backend/consumer-entry.ts", "./backend/ingest-entry.ts"],
  outdir: "dist",
  target: "bun",
  minify: true,
  external: ["crypto"],
  plugins: [precompile.bun()],
});
if (!bundle.success) throw new AggregateError(bundle.logs, "Failed to bundle the backend");
await cp("db/migrations", "dist/migrations", { recursive: true });

const wasm = bundle.outputs
  .filter((output) => output.path.endsWith(".wasm"))
  .map((output) => basename(output.path));
for (const [entrypoint, executable, assets] of [
  ["index.js", "benemetrics-api", ["migrations", "public", "assets", ...wasm]],
  ["consumer-entry.js", "benemetrics-consumer", ["migrations"]],
  ["ingest-entry.js", "benemetrics-ingest", ["migrations", ...wasm]],
] as const) {
  const compiler = Bun.spawn(
    [
      process.execPath, "compile", `./${entrypoint}`, "--outfile", executable,
      ...assets.flatMap((asset) => ["--asset", asset]),
    ],
    { cwd: "dist", stdout: "inherit", stderr: "inherit" },
  );
  const code = await compiler.exited;
  if (code !== 0) process.exit(code);
}
