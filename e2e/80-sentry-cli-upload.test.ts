/**
 * E2E Test: the real sentry-cli uploads source maps to this server.
 *
 * Runs the pinned `@sentry/cli` binary against a live listener, so the
 * upload surface is tested against the client it claims to be compatible
 * with, not against a hand-built request. An event ingested afterwards must
 * come back with its frames rewritten to the original source position, and
 * a rotated token must stop working.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
  type TestServer,
  makeApiRequest,
  ingestFrame,
  runSentryCli,
  uploadWithSentryCli,
} from "./test-helpers";

let testServer: TestServer;
const admin = makeApiRequest(() => testServer.baseUrl);

// Generated line 1 maps to app.ts line 1, generated line 2 to app.ts line 2.
const BUILD = {
  "static/app.js":
    "function a(){\nthrow new Error('boom')}\n//# sourceMappingURL=app.js.map\n",
  "static/app.js.map": JSON.stringify({
    version: 3,
    file: "app.js",
    sources: ["app.ts"],
    sourcesContent: ["function boom() {\n  throw new Error('boom');\n}\n"],
    names: [],
    mappings: "AAAA;AACA",
  }),
};

async function rotateToken(): Promise<string> {
  const response = await admin(
    "POST",
    `/api/apps/${testServer.appId}/source-map-token/rotate`,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { token: string }).token;
}

const upload = (token: string, release: string) =>
  uploadWithSentryCli({
    baseUrl: testServer.baseUrl,
    token,
    release,
    urlPrefix: "~",
    files: BUILD,
  });

beforeAll(async () => {
  testServer = await startTestServer();
}, 30000);

afterAll(() => {
  testServer?.stop();
});

describe("sentry-cli source-map upload", () => {
  it("uploads with `sourcemaps upload` and symbolicates later events", async () => {
    const release = `cli-${crypto.randomUUID().slice(0, 8)}`;
    const result = await upload(await rotateToken(), release);
    expect(result.output).toContain("File processing complete");
    expect(result.exitCode).toBe(0);

    expect(
      await ingestFrame(testServer, release, {
        filename: "https://cdn.example.com/static/app.js",
        lineno: 2,
        colno: 1,
        function: "a",
      }),
    ).toMatchObject({
      filename: "app.ts",
      lineno: 2,
      colno: 1,
    });
  }, 60000);

  it("symbolicates through a map named and placed apart from its file", async () => {
    const release = `cli-${crypto.randomUUID().slice(0, 8)}`;
    const result = await uploadWithSentryCli({
      baseUrl: testServer.baseUrl,
      token: await rotateToken(),
      release,
      urlPrefix: "~",
      files: {
        "static/app.js": BUILD["static/app.js"].replace(
          "app.js.map",
          "../maps/app.map",
        ),
        "maps/app.map": BUILD["static/app.js.map"],
      },
    });
    expect(result.exitCode).toBe(0);
    expect(
      await ingestFrame(testServer, release, {
        filename: "https://cdn.example.com/static/app.js",
        lineno: 2,
        colno: 1,
      }),
    ).toMatchObject({ filename: "app.ts", lineno: 2 });
  }, 60000);

  it("re-uploading the same build succeeds and still symbolicates", async () => {
    const token = await rotateToken();
    const release = `cli-${crypto.randomUUID().slice(0, 8)}`;
    expect((await upload(token, release)).exitCode).toBe(0);
    expect((await upload(token, release)).exitCode).toBe(0);
    expect(
      await ingestFrame(testServer, release, {
        filename: "https://cdn.example.com/static/app.js",
        lineno: 2,
        colno: 1,
      }),
    ).toMatchObject({ filename: "app.ts", lineno: 2 });
  }, 60000);

  it("rejects the old token after a rotation", async () => {
    const old = await rotateToken();
    await rotateToken();
    const result = await upload(old, `cli-${crypto.randomUUID().slice(0, 8)}`);
    expect(result.exitCode).not.toBe(0);
  }, 60000);

  // Bundler plugins (e.g. @sentry/vite-plugin) run these around the upload.
  // The server answers them as compatibility no-ops: releases come from
  // ingested events, so there is nothing to read back.
  it("accepts `releases new` / `releases finalize`", async () => {
    const token = await rotateToken();
    const release = `cli-${crypto.randomUUID().slice(0, 8)}`;
    for (const args of [
      ["releases", "new", release],
      ["releases", "finalize", release],
    ]) {
      const result = await runSentryCli(testServer.baseUrl, token, args);
      expect(result.output).not.toContain("error:");
      expect(result.exitCode).toBe(0);
    }
  }, 60000);
});
