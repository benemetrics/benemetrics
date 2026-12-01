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
  it("rejects a body that is not valid JSON", async () => {
    const response = await handleFetch(`${TEST_ORIGIN}/api/apps/${app.appId}`, {
      method: "PATCH",
      headers: ADMIN_HEADERS,
      body: "not json",
    });
    expect(response.status).toBe(400);
  });
});
