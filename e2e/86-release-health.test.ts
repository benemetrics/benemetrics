/**
 * E2E Test: release health numbers.
 *
 * Session updates are sent as SDK envelopes; the releases API and the app's
 * crash-free totals must count each session once, count it crashed only
 * when it crashed, and leave out sessions that carry no release.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";

let testServer: TestServer;

interface Totals {
  sessionCount: number;
  crashedSessionCount: number;
}

async function send(items: Array<[object, object]>): Promise<void> {
  const lines = [JSON.stringify({ event_id: crypto.randomUUID() })];
  for (const [header, payload] of items) {
    lines.push(JSON.stringify(header), JSON.stringify(payload));
  }
  const response = await fetch(`${testServer.baseUrl}/api/1/envelope/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth": `Sentry sentry_key=${encodeURIComponent(testServer.publicKey)}, sentry_version=7`,
    },
    body: `${lines.join("\n")}\n`,
  });
  expect(response.status).toBe(200);
}

const update = (
  sid: string,
  status: string,
  options: { init?: boolean; release?: string } = {},
): [object, object] => [
  { type: "session" },
  {
    sid,
    init: options.init ?? false,
    started: new Date().toISOString(),
    timestamp: new Date().toISOString(),
    status,
    errors: status === "ok" ? 0 : 1,
    attrs: options.release ? { release: options.release } : {},
  },
];

async function crashFree(): Promise<Totals> {
  const response = await fetch(
    `${testServer.baseUrl}/api/apps/${testServer.appId}/crash-free`,
    { headers: ADMIN_HEADERS },
  );
  expect(response.status).toBe(200);
  return (await response.json()) as Totals;
}

async function release(version: string): Promise<Totals | undefined> {
  const response = await fetch(
    `${testServer.baseUrl}/api/apps/${testServer.appId}/releases`,
    { headers: ADMIN_HEADERS },
  );
  const body = (await response.json()) as {
    data: Array<Totals & { version: string }>;
  };
  return body.data.find((row) => row.version === version);
}

describe("Release health", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("counts each session once and a crash only when it crashed", async () => {
    await send([
      update("s1", "ok", { init: true, release: "rh-a" }),
      update("s2", "ok", { init: true, release: "rh-a" }),
      update("s3", "ok", { init: true, release: "rh-a" }),
    ]);
    await send([update("s1", "ok", { init: true, release: "rh-a" })]);
    await send([update("s2", "crashed", { release: "rh-a" })]);
    await send([update("s3", "abnormal", { release: "rh-a" })]);

    const row = await waitFor(
      () => release("rh-a"),
      (found) => found?.crashedSessionCount === 1,
      20000,
    );
    expect(row).toMatchObject({ sessionCount: 3, crashedSessionCount: 1 });
  }, 60000);

  it("adds the aggregated sessions of server SDKs", async () => {
    await send([
      [
        { type: "sessions" },
        {
          attrs: { release: "rh-b" },
          aggregates: [
            { started: new Date().toISOString(), exited: 5, crashed: 1 },
          ],
        },
      ],
    ]);
    const row = await waitFor(
      () => release("rh-b"),
      (found) => found !== undefined,
      20000,
    );
    expect(row).toMatchObject({ sessionCount: 6, crashedSessionCount: 1 });
  }, 60000);

  it("leaves sessions without a release out of every count", async () => {
    await send([update("orphan", "crashed", { init: true })]);
    await send([update("sentinel", "ok", { init: true, release: "rh-c" })]);
    await waitFor(
      () => release("rh-c"),
      (found) => found !== undefined,
      20000,
    );
    expect(await release("")).toBeUndefined();
    expect(await crashFree()).toEqual({
      sessionCount: 10,
      crashedSessionCount: 2,
    });
  }, 30000);
});
