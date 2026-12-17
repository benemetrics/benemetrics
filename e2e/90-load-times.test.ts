/**
 * E2E Test: load times in a real browser.
 *
 * Each page is opened from a blank tab and timed until it has settled: its
 * content is on screen and no skeleton or loading text is left. The page is
 * opened once before, untimed, so the timed open reads the page's JavaScript
 * from the browser's cache and the time is the page's own, not the download of
 * its code. The replay is timed from the click on "Watch replay" until the
 * player is on screen, after a first untimed run that loads the player's code.
 * Each API request a page makes is timed again on its own (the browser's own
 * timings include its busy main thread), and so is each replay segment as the
 * object store serves it. The times depend on the machine, so they are only
 * printed; the tests fail only when a page, the replay player or a segment
 * never loads.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  ADMIN_JWT,
  primeSession,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";

const REPLAY_ID = "load-times-replay-0000-4000-8000-000000000001";
const MESSAGE = `Load times ${crypto.randomUUID()}`;

let testServer: TestServer;
let view: Bun.WebView;
let issueId = "";
const timings: Record<string, number> = {};
const apiCalls: string[] = [];

function envelope(
  header: Record<string, unknown>,
  items: Array<{ header: Record<string, unknown>; payload: unknown }>,
): string {
  return [
    JSON.stringify(header),
    ...items.flatMap(({ header: itemHeader, payload }) => {
      const text = JSON.stringify(payload);
      return [JSON.stringify({ ...itemHeader, length: Buffer.byteLength(text) }), text];
    }),
  ].join("\n");
}

async function send(body: string): Promise<void> {
  const dsn = new URL(testServer.dsn);
  const response = await fetch(`${testServer.baseUrl}/api${dsn.pathname}/envelope/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth": `Sentry sentry_key=${encodeURIComponent(dsn.username)}, sentry_version=7`,
    },
    body,
  });
  expect(response.status).toBe(200);
}

function recording(timestamp: number) {
  return [
    { type: 4, data: { href: "https://example.com", width: 1280, height: 720 }, timestamp },
    {
      type: 2,
      data: {
        node: {
          type: 0,
          id: 1,
          childNodes: [
            {
              type: 2,
              id: 2,
              tagName: "html",
              attributes: {},
              childNodes: [
                {
                  type: 2,
                  id: 3,
                  tagName: "body",
                  attributes: {},
                  childNodes: [{ type: 3, id: 4, textContent: "checkout", isStyle: false }],
                },
              ],
            },
          ],
        },
        initialOffset: { top: 0, left: 0 },
      },
      timestamp: timestamp + 1,
    },
    { type: 3, data: { source: 0, texts: [] }, timestamp: timestamp + 2 },
  ];
}

async function settled(ready: string): Promise<void> {
  const check = `(() => {
    const ready = ${ready};
    const loading = document.querySelector(".animate-pulse, [role=status][aria-label^=Loading]");
    return ready && !loading && !/Loading/.test(document.body.innerText);
  })()`;
  const deadline = performance.now() + 10000;
  while (performance.now() < deadline) {
    if ((await view.evaluate(check).catch(() => false)) === true) return;
  }
  const page = await view.evaluate("document.body.innerText.slice(0, 600) + ' | pulse:' + document.querySelectorAll('.animate-pulse').length + ' | status:' + document.querySelectorAll('[role=status]').length");
  throw new Error(`not settled within 10s: ${ready}\n${page}`);
}

async function timeApiCalls(): Promise<void> {
  const urls = JSON.parse(
    (await view.evaluate(
      `JSON.stringify([...new Set(performance.getEntriesByType("resource")
        .map((entry) => entry.name)
        .filter((name) => new URL(name).pathname.startsWith("/api/") && !name.endsWith("/live")))])`,
    )) as string,
  ) as string[];
  for (const url of urls) {
    const took: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const start = performance.now();
      await (await fetch(url, { headers: ADMIN_HEADERS })).arrayBuffer();
      took.push(performance.now() - start);
    }
    const median = took.sort((a, b) => a - b)[2]!;
    apiCalls.push(`${new URL(url).pathname.replace(/[0-9a-f-]{36}/g, ":id")} ${median.toFixed(1)}ms`);
  }
}

async function open(path: string, ready: string): Promise<number> {
  await view.navigate(`${testServer.baseUrl}${path}`);
  await settled(ready);
  await view.navigate("about:blank");
  const start = performance.now();
  await view.navigate(`${testServer.baseUrl}${path}`);
  await settled(ready);
  return performance.now() - start;
}

const issuePath = () => `/projects/${testServer.projectId}/apps/${testServer.appId}/issues/${issueId}`;
const issueReady = () =>
  `document.body.innerText.toLowerCase().includes("stack trace") && !!document.querySelector('[aria-label="Events in the last 24 hours"]')`;

async function watchReplay(): Promise<number> {
  await view.evaluate(`(() => {
    const watch = Array.from(document.querySelectorAll("button"))
      .find((el) => el.innerText.includes("Watch replay"));
    if (watch) watch.click();
  })()`);
  const start = performance.now();
  const deadline = start + 30000;
  while (performance.now() < deadline) {
    const player = await view.evaluate(
      `!!document.querySelector("[role=dialog] .rr-player") && !/Loading replay/.test(document.body.innerText)`,
    );
    if (player === true) return performance.now() - start;
  }
  return Infinity;
}

describe("Load times", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    const eventId = crypto.randomUUID();
    await send(
      envelope({ event_id: eventId, sent_at: new Date().toISOString() }, [
        {
          header: { type: "event", content_type: "application/json" },
          payload: {
            event_id: eventId,
            level: "error",
            platform: "frontend",
            timestamp: Date.now() / 1000,
            contexts: { replay: { replay_id: REPLAY_ID } },
            exception: {
              values: [
                {
                  type: "TypeError",
                  value: MESSAGE,
                  stacktrace: {
                    frames: [
                      { filename: "app.js", function: "run", lineno: 3, colno: 4, in_app: true },
                    ],
                  },
                },
              ],
            },
          },
        },
      ]),
    );
    for (const segment of [0, 1]) {
      const timestamp = Date.now() + segment * 1000;
      await send(
        envelope({ event_id: crypto.randomUUID(), sent_at: new Date().toISOString() }, [
          {
            header: { type: "replay_event", content_type: "application/json" },
            payload: {
              type: "replay_event",
              replay_id: REPLAY_ID,
              segment_id: segment,
              replay_type: "session",
              timestamp: timestamp / 1000,
            },
          },
          {
            header: { type: "replay_recording", content_type: "application/json" },
            payload: recording(timestamp),
          },
        ]),
      );
    }
    issueId = (await waitFor(
      async () => {
        const response = await fetch(
          `${testServer.baseUrl}/api/apps/${testServer.appId}/issues`,
          { headers: ADMIN_HEADERS },
        );
        const { data } = (await response.json()) as {
          data: Array<{ id: string; title: string }>;
        };
        return data.find((issue) => issue.title.includes(MESSAGE))?.id;
      },
      (id) => id !== undefined,
      30000,
    ))!;

    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
  }, 60000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
    console.log("load times (ms):", JSON.stringify(timings));
    console.log("api calls:", apiCalls.join("\n"));
  });

  it("loads an app", async () => {
    timings["app"] = await open(
      `/projects/${testServer.projectId}/apps/${testServer.appId}`,
      `document.body.innerText.includes(${JSON.stringify(MESSAGE)})`,
    );
    await timeApiCalls();
  }, 60000);

  it("loads an issue", async () => {
    timings["issue"] = await open(issuePath(), issueReady());
    await timeApiCalls();
  }, 60000);

  it("loads a session replay", async () => {
    await watchReplay();
    await open(issuePath(), issueReady());
    timings["replay"] = await watchReplay();
    expect(Number.isFinite(timings["replay"])).toBe(true);
    await timeApiCalls();
  }, 60000);

  it("serves each replay segment", async () => {
    const replay = (await (
      await fetch(
        `${testServer.baseUrl}/api/apps/${testServer.appId}/replays/${REPLAY_ID}?limit=50`,
        { headers: ADMIN_HEADERS },
      )
    ).json()) as { segments: Array<{ url: string }> };
    expect(replay.segments).toHaveLength(2);
    for (const [index, { url }] of replay.segments.entries()) {
      const took: number[] = [];
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const start = performance.now();
        const response = await fetch(url);
        await response.arrayBuffer();
        expect(response.status).toBe(200);
        took.push(performance.now() - start);
      }
      const median = took.sort((a, b) => a - b)[2]!;
      apiCalls.push(`replay segment ${index} ${median.toFixed(1)}ms`);
    }
  }, 60000);
});
