/**
 * E2E Test: a real bundler build with the official Sentry plugin.
 *
 * Most JS apps upload source maps through a Sentry bundler plugin, not by
 * calling sentry-cli themselves. This builds a tiny app with esbuild and the
 * pinned `@sentry/esbuild-plugin` against a live listener. The plugin 11.x
 * uploads through the JS `sentry` CLI, not the Rust sentry-cli of e2e/80.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { sentryEsbuildPlugin } from "@sentry/esbuild-plugin";
import {
  startTestServer,
  type TestServer,
  makeApiRequest,
  ingestFrame,
} from "./test-helpers";

let testServer: TestServer;
const admin = makeApiRequest(() => testServer.baseUrl);
let token = "";
let workDir = "";

beforeAll(async () => {
  testServer = await startTestServer();
  token = (
    (await (
      await admin(
        "POST",
        `/api/apps/${testServer.appId}/source-map-token/rotate`,
      )
    ).json()) as { token: string }
  ).token;
  workDir = await mkdtemp(join(tmpdir(), "sentry-plugin-e2e-"));
  await writeFile(
    join(workDir, "app.ts"),
    'export function boom(): never {\n  throw new Error("boom");\n}\nboom();\n',
  );
}, 30000);

afterAll(async () => {
  testServer?.stop();
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

// Builds the app; any plugin failure (upload included) fails the build.
async function buildWithPlugin(outdir: string, release: string | undefined) {
  const errors: string[] = [];
  await build({
    entryPoints: [join(workDir, "app.ts")],
    bundle: true,
    minify: true,
    sourcemap: true,
    outdir: join(workDir, outdir),
    logLevel: "silent",
    plugins: [
      sentryEsbuildPlugin({
        url: testServer.baseUrl,
        authToken: token,
        org: "o",
        project: "p",
        telemetry: false,
        // An empty name stops the plugin falling back to the git SHA.
        release: release
          ? { name: release }
          : { name: "", inject: false, create: false },
        errorHandler: (error) => {
          errors.push(String((error as Error).stack ?? error));
        },
      }),
    ],
  });
  return errors;
}

// Points a frame at the `throw` in the build's minified output, with the
// debug ID the plugin injected listed as the SDK reports it.
async function ingestThrow(outdir: string, release: string | undefined) {
  const code = await readFile(join(workDir, outdir, "app.js"), "utf8");
  const lines = code.split("\n");
  const lineIndex = lines.findIndex((line) => line.includes("throw"));
  const filename = "https://cdn.example.com/app.js";
  return ingestFrame(
    testServer,
    release,
    {
      filename,
      lineno: lineIndex + 1,
      colno: lines[lineIndex]!.indexOf("throw") + 1,
    },
    {
      debug_meta: {
        images: [
          {
            type: "sourcemap",
            code_file: filename,
            debug_id: code.match(/sentry-dbid-([0-9a-f-]{36})/)![1],
          },
        ],
      },
    },
  );
}

describe("Sentry esbuild plugin", () => {
  // The plugin uploads its build under random names; the debug ID it
  // injects is what matches an event's frames to the map.
  it("symbolicates the events of a build with a release", async () => {
    const release = `plugin-${crypto.randomUUID().slice(0, 8)}`;
    expect(await buildWithPlugin("with-release", release)).toEqual([]);
    const frame = await ingestThrow("with-release", release);
    expect(String(frame.filename)).toEndWith("app.ts");
    expect(frame.lineno).toBe(2);
  }, 60000);

  // Without a release name (no SENTRY_RELEASE, no git) the upload carries
  // debug IDs only.
  it("symbolicates the events of a build without a release", async () => {
    expect(await buildWithPlugin("debug-ids", undefined)).toEqual([]);
    const frame = await ingestThrow("debug-ids", undefined);
    expect(String(frame.filename)).toEndWith("app.ts");
    expect(frame.lineno).toBe(2);
  }, 60000);
});
