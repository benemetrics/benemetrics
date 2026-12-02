/**
 * Malformed client input on the app routes is a 4xx, never a 500, and odd
 * but parseable ingest payloads are stored rather than crashing ingestion.
 */
import { describe, it, expect, beforeAll } from "bun:test";
import {
  ADMIN_HEADERS,
  handleFetch,
  startTestApp,
  TEST_ORIGIN,
  type TestApp,
} from "./test-helpers";

let app: TestApp;

beforeAll(async () => {
  app = await startTestApp();
});

const ingest = (path: string, body: string) =>
  handleFetch(`${TEST_ORIGIN}/api/1/${path}?sentry_key=${app.publicKey}`, {
    method: "POST",
    body,
  });

const get = (path: string) =>
  handleFetch(`${TEST_ORIGIN}${path}`, { headers: ADMIN_HEADERS });

const cursor = (value: unknown) =>
  encodeURIComponent(Buffer.from(JSON.stringify(value)).toString("base64"));

describe("ingest", () => {
  it("rejects a store body that is not a JSON object", async () => {
    for (const body of ["null", "[1]", "5", '"x"']) {
      expect((await ingest("store/", body)).status).toBe(400);
    }
  });

  it("rejects an envelope whose header is not an object", async () => {
    for (const header of ["null", "[1]"]) {
      expect(
        (await ingest("envelope/", `${header}\n{"type":"event"}\n{}\n`)).status,
      ).toBe(400);
    }
  });

  it("stores span items whose payload is null or holds null spans", async () => {
    for (const payload of ["null", '{"version":2,"items":[null]}']) {
      expect(
        (
          await ingest(
            "envelope/",
            `{"event_id":"a"}\n{"type":"span"}\n${payload}\n`,
          )
        ).status,
      ).toBe(200);
    }
  });

  it("replaces an event_id longer than 64 characters", async () => {
    const response = await ingest(
      "envelope/",
      `{"event_id":"${"a".repeat(65)}"}\n{"type":"replay_recording"}\n[{"timestamp":1}]\n`,
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { id: string }).id).toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });

  it("replaces a non-string envelope event_id", async () => {
    const response = await ingest(
      "envelope/",
      `{"event_id":5}\n{"type":"replay_recording"}\n[{"timestamp":1}]\n`,
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { id: string }).id).toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });
});

describe("reads", () => {
  it("rejects malformed issue cursors", async () => {
    for (const [value, sort] of [
      [{}, "new"],
      [5, "new"],
      [{ value: "not-a-date", fingerprint: "x" }, "new"],
      [{ value: "abc", fingerprint: "x" }, "frequent"],
    ] as const) {
      expect(
        (
          await get(
            `/api/apps/${app.appId}/issues?sort=${sort}&cursor=${cursor(value)}`,
          )
        ).status,
      ).toBe(400);
    }
  });

  it("rejects a rule cursor that is not a rule id", async () => {
    expect((await get(`/api/apps/${app.appId}/rules?cursor=x`)).status).toBe(
      400,
    );
  });

  it("rejects event time bounds that are not ISO dates", async () => {
    for (const bound of ["since", "until"]) {
      expect(
        (await get(`/api/apps/${app.appId}/events?${bound}=garbage`)).status,
      ).toBe(400);
    }
  });
});

describe("writes", () => {
  const send = (method: string, path: string, body: unknown) =>
    handleFetch(`${TEST_ORIGIN}${path}`, {
      method,
      headers: ADMIN_HEADERS,
      body: JSON.stringify(body),
    });

  it("trims names and bounds them to 1–200 characters", async () => {
    for (const name of ["   ", "x".repeat(201)]) {
      expect(
        (await send("PATCH", `/api/apps/${app.appId}`, { name })).status,
      ).toBe(400);
      expect(
        (
          await send("POST", `/api/apps/${app.appId}/rules`, {
            name,
            trigger: "new_issue",
          })
        ).status,
      ).toBe(400);
    }
    const renamed = await send("PATCH", `/api/apps/${app.appId}`, {
      name: "  Checkout  ",
    });
    expect(((await renamed.json()) as { name: string }).name).toBe("Checkout");
    const rule = await send("POST", `/api/apps/${app.appId}/rules`, {
      name: "  On new issue ",
      trigger: "new_issue",
    });
    expect(((await rule.json()) as { name: string }).name).toBe("On new issue");
  });

  it("rejects a body that is not valid JSON", async () => {
    const response = await handleFetch(`${TEST_ORIGIN}/api/apps/${app.appId}`, {
      method: "PATCH",
      headers: ADMIN_HEADERS,
      body: "not json",
    });
    expect(response.status).toBe(400);
  });
});

// The global ArkType config drops undeclared keys, so a route that spreads
// its validated body into a row cannot carry client-chosen columns.
describe("undeclared body keys", () => {
  // ArkType reads its config when it first loads. The test preload sets it
  // up front, so only the server entry's import order shows whether
  // production gets it too.
  it("are dropped in production: the config is the server's first import", async () => {
    const source = await Bun.file(
      new URL("../index.ts", import.meta.url),
    ).text();
    expect(source.match(/^import .*$/m)?.[0]).toBe(
      'import "./arktype-config";',
    );
  });

  it("cannot move a new app into another project or pick its key", async () => {
    const other = await startTestApp();
    const response = await handleFetch(
      `${TEST_ORIGIN}/api/projects/${app.projectId}/apps`,
      {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          name: "Injected",
          platform: "frontend",
          projectId: other.projectId,
          publicKey: "f".repeat(32),
        }),
      },
    );
    expect(response.status).toBe(200);
    const created = (await response.json()) as {
      projectId: string;
      publicKey: string;
    };
    expect(created.projectId).toBe(app.projectId);
    expect(created.publicKey).not.toBe("f".repeat(32));
  });
});

describe("service setup size", () => {
  it("rejects more than 100 log mappings or scrape prefixes", async () => {
    const service = await startTestApp("service");
    const put = (path: string, body: unknown) =>
      handleFetch(`${TEST_ORIGIN}/api/apps/${service.appId}/${path}`, {
        method: "PUT",
        headers: ADMIN_HEADERS,
        body: JSON.stringify(body),
      });
    const logConfig = (count: number) => ({
      format: "json",
      regex: "",
      mappings: Array.from({ length: count }, () => ({
        target: "message",
        kind: "field",
        source: "msg",
      })),
      unmapped: "drop",
      version: 1,
    });
    const scrapeConfig = (count: number) => ({
      url: "http://metrics.local/metrics",
      frequency: 60,
      prefixes: Array.from({ length: count }, (_, i) => `p${i}`),
    });
    expect((await put("log-config", logConfig(100))).status).toBe(200);
    expect((await put("log-config", logConfig(101))).status).toBe(400);
    expect((await put("scrape-config", scrapeConfig(100))).status).toBe(200);
    expect((await put("scrape-config", scrapeConfig(101))).status).toBe(400);
  });
});
