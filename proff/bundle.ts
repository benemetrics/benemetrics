import tailwind from "bun-plugin-tailwind";
import { eachMapping, TraceMap } from "@jridgewell/trace-mapping";
import { rm } from "node:fs/promises";
import { Glob } from "bun";
import { STATE, api, baseUrl, stateFile } from "./lib";

export interface Frame {
  filename: string;
  lineno: number;
  colno: number;
  function: string | null;
  in_app: boolean;
}

const dir = `${STATE}/bundle`;

export async function buildBundle(): Promise<Frame[]> {
  await rm(dir, { recursive: true, force: true });
  const result = await Bun.build({
    entrypoints: ["./frontend/main.tsx"],
    outdir: dir,
    target: "browser",
    publicPath: "/assets/",
    splitting: true,
    minify: true,
    sourcemap: "external",
    external: ["/assets/fonts/*"],
    naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]" },
    plugins: [tailwind],
  });
  if (!result.success) throw new Error(result.logs.join("\n"));
  const frames: Frame[] = [];
  for await (const path of new Glob("*.js").scan(dir)) {
    const map = new TraceMap(await Bun.file(`${dir}/${path}.map`).text());
    eachMapping(map, (m) => {
      if (m.source && m.originalLine && Math.random() < 0.02)
        frames.push({
          filename: `https://shop.proff.test/assets/${path}`,
          lineno: m.generatedLine,
          colno: m.generatedColumn + 1,
          function: m.name,
          in_app: !m.source.includes("node_modules"),
        });
    });
  }
  await Bun.write(stateFile("frames"), JSON.stringify(frames));
  return frames;
}

export async function uploadBundle(appId: string, release: string) {
  const { token } = await api<{ token: string }>("sut", "POST", `/apps/${appId}/source-map-token/rotate`);
  const proc = Bun.spawn(["node_modules/.bin/sentry-cli", "sourcemaps", "upload", "--release", release, "--url-prefix", "~/assets", dir], {
    env: { ...process.env, SENTRY_URL: baseUrl("sut"), SENTRY_AUTH_TOKEN: token, SENTRY_ORG: "o", SENTRY_PROJECT: "p", SENTRY_DISABLE_UPDATE_CHECK: "true", SENTRY_LOAD_DOTENV: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
  if ((await proc.exited) !== 0) throw new Error(`source map upload failed\n${output}`);
  console.log(output.split("\n").filter((l) => /uploaded|complete|files/i.test(l)).join("\n"));
}
