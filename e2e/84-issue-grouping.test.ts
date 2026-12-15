/**
 * E2E Test: how events group into issues.
 *
 * Events are sent to a real listener; the issues API must answer with one
 * issue per distinct failure and the number of events that hit it: events
 * from the same crash site group whatever their message, a different
 * function, exception type or message-only text is another issue, and an
 * explicit fingerprint overrides the default.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  makeApiRequest,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";

const api = makeApiRequest(() => testServer.baseUrl);
let testServer: TestServer;

interface IssueRow {
  id: string;
  title: string;
  eventCount: number;
  latestEventId: string;
}

async function send(payload: Record<string, unknown>): Promise<string> {
  const eventId = crypto.randomUUID().replaceAll("-", "");
  const response = await fetch(
    `${testServer.baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(testServer.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_id: eventId, level: "error", ...payload }),
    },
  );
  expect(response.status).toBe(200);
  return eventId;
}

const failure = (
  type: string,
  value: string,
  filename: string,
  fn: string,
  extra: Record<string, unknown> = {},
) => ({
  exception: {
    values: [
      {
        type,
        value,
        stacktrace: { frames: [{ filename, function: fn, in_app: true }] },
      },
    ],
  },
  ...extra,
});

async function issues(): Promise<IssueRow[]> {
  const response = await api(
    "GET",
    `/api/apps/${testServer.appId}/issues?limit=200`,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: IssueRow[] }).data;
}

async function issueWith(
  title: string,
  eventCount: number,
): Promise<IssueRow> {
  const rows = await waitFor(
    issues,
    (all) =>
      all.find((row) => row.title === title)?.eventCount === eventCount,
    20000,
  );
  return rows.find((row) => row.title === title)!;
}

describe("Issue grouping", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("groups events from the same crash site into one issue, whatever the message", async () => {
    let last = "";
    for (let user = 1; user <= 5; user += 1) {
      last = await send(
        failure("TypeError", `user ${user} has no cart`, "cart.js", "total"),
      );
    }
    const rows = await waitFor(
      issues,
      (all) => all.some((row) => row.eventCount === 5),
      20000,
    );
    const matching = rows.filter((row) => row.eventCount === 5);
    expect(matching).toHaveLength(1);
    expect(rows).toHaveLength(1);

    const stored = (await (
      await api(
        "GET",
        `/api/apps/${testServer.appId}/issues/${matching[0]!.id}/events?limit=10`,
      )
    ).json()) as { data: Array<{ eventId: string }> };
    expect(stored.data).toHaveLength(5);
    expect(stored.data.map((event) => event.eventId)).toContain(last);
  }, 60000);

  it("opens another issue for another function, another type and another file", async () => {
    await send(failure("TypeError", "no cart", "cart.js", "tax"));
    await send(failure("RangeError", "no cart", "cart.js", "total"));
    await send(failure("TypeError", "no cart", "checkout.js", "total"));
    const rows = await waitFor(
      issues,
      (all) => all.length === 4,
      20000,
    );
    expect(rows.map((row) => row.eventCount).sort()).toEqual([1, 1, 1, 5]);
  }, 60000);

  it("groups message-only events by their text", async () => {
    for (let i = 0; i < 3; i += 1) await send({ message: "disk almost full" });
    await send({ message: "memory almost full" });
    expect((await issueWith("disk almost full", 3)).eventCount).toBe(3);
    expect((await issueWith("memory almost full", 1)).eventCount).toBe(1);
  }, 60000);

  it("lets an explicit fingerprint override the crash site", async () => {
    await send(
      failure("TypeError", "a", "pay.js", "charge", {
        fingerprint: ["payment-outage"],
      }),
    );
    await send(
      failure("RangeError", "b", "refund.js", "issue", {
        fingerprint: ["payment-outage"],
      }),
    );
    const outage = await waitFor(
      issues,
      (all) => all.some((row) => row.eventCount === 2),
      20000,
    );
    expect(outage.filter((row) => row.eventCount === 2)).toHaveLength(1);

    await send(
      failure("TypeError", "c", "pay.js", "charge", {
        fingerprint: ["{{ default }}", "tenant-1"],
      }),
    );
    await send(
      failure("TypeError", "c", "pay.js", "charge", {
        fingerprint: ["{{ default }}", "tenant-2"],
      }),
    );
    await send(
      failure("TypeError", "c", "pay.js", "charge", {
        fingerprint: ["{{ default }}", "tenant-2"],
      }),
    );
    const split = await waitFor(
      async () =>
        (await issues()).filter((row) => row.title === "TypeError: c"),
      (rows) =>
        rows.length === 2 &&
        rows
          .map((row) => row.eventCount)
          .sort()
          .join() === "1,2",
      20000,
    );
    expect(split.map((row) => row.eventCount).sort()).toEqual([1, 2]);
  }, 60000);
});
