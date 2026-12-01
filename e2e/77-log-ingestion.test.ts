/**
 * E2E Test: log ingestion over a real HTTP listener.
 *
 * Saves parse rules via `PUT /api/apps/:appId/log-config`, posts NDJSON
 * log batches to `/api/:number/logs` with the `X-Glitchlog-Key` header,
 * then reads the results back: normal logs surface as events, error logs
 * additionally surface as an issue.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  startTestServer,
  waitFor,
  waitForEventListItem,
  type TestServer,
} from "./test-helpers";

let testServer: TestServer;

const INFO_BODY = "user signed in ok";
const ERROR_BODY = "payment 4821 failed: card_declined";
const INFO_BODY_LOGFMT = "cache warmed ok";
const ERROR_BODY_LOGFMT = "db pool exhausted";
const INFO_BODY_REGEX = "worker heartbeat ok";
const ERROR_BODY_REGEX = "checkout timeout after 30000ms";

interface LogEventItem {
  id: string;
  itemTypes: string[];
  event?: {
    message?: string;
    level?: string;
    environment?: string;
  } | null;
}

interface IssueRow {
  title: string;
  level: string;
}

function postLogs(
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${testServer.baseUrl}/api/1/logs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-ndjson",
      ...headers,
    },
    body,
  });
}

const withKey = () => ({ "X-Glitchlog-Key": testServer.publicKey });

async function waitForIssue(title: string): Promise<IssueRow | null> {
  return waitFor(
    async () => {
      const response = await fetch(
        `${testServer.baseUrl}/api/apps/${testServer.appId}/issues?limit=100`,
        { headers: ADMIN_HEADERS },
      );
      if (!response.ok) return null;
      const body = (await response.json()) as { data: IssueRow[] };
      return body.data.find((issue) => issue.title.includes(title)) ?? null;
    },
    (issue) => issue !== null,
    20000,
  );
}

describe("Log ingestion", () => {
  beforeAll(async () => {
    testServer = await startTestServer("service");
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("persists the parse rules on the app", async () => {
    const response = await fetch(
      `${testServer.baseUrl}/api/apps/${testServer.appId}/log-config`,
      {
        method: "PUT",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          format: "json",
          regex: "",
          unmapped: "drop",
          version: 1,
          mappings: [
            { target: "message", kind: "field", source: "body" },
            {
              target: "level",
              kind: "field",
              source: "severity",
              coerce: "level",
            },
            {
              target: "timestamp",
              kind: "field",
              source: "ts",
              coerce: "timestamp",
            },
            { target: "environment", kind: "constant", value: "production" },
          ],
        }),
      },
    );
    expect(response.status).toBe(200);
    const saved = (await response.json()) as { logConfig: unknown };
    expect(saved.logConfig).toMatchObject({ format: "json", unmapped: "drop" });
  }, 30000);

  it("rejects batches without a valid log key or without lines", async () => {
    const line = `${JSON.stringify({ ts: "2026-10-28T23:01:02Z", severity: "info", body: INFO_BODY })}\n`;
    expect((await postLogs(line)).status).toBe(401);
    expect(
      (await postLogs(line, { "X-Glitchlog-Key": "0".repeat(32) })).status,
    ).toBe(401);
    expect((await postLogs("\n", withKey())).status).toBe(400);
  }, 30000);

  it("stores normal logs as events with the mapped fields, dropping unparsable lines", async () => {
    const lines = [
      JSON.stringify({
        ts: "2026-10-28T23:01:02Z",
        severity: "info",
        body: INFO_BODY,
      }),
      "not json at all",
    ].join("\n");
    const response = await postLogs(`${lines}\n`, withKey());
    expect(response.status).toBe(200);

    const item = await waitForEventListItem<LogEventItem>(
      testServer.baseUrl,
      (entry) => entry.event?.message === INFO_BODY,
      20000,
      testServer.appId,
    );
    // The unparsable line was dropped: the batch stored one event item.
    expect(item.itemTypes).toEqual(["event"]);
    expect(item.event?.level).toBe("info");
    expect(item.event?.environment).toBe("production");
  }, 40000);

  it("creates an issue from an error log", async () => {
    const line = JSON.stringify({
      ts: "2026-10-28T23:02:14Z",
      severity: "ERROR",
      body: ERROR_BODY,
    });
    const response = await postLogs(`${line}\n`, withKey());
    expect(response.status).toBe(200);

    const issue = await waitForIssue(ERROR_BODY);
    expect(issue!.level).toBe("error");
  }, 40000);

  it("stores each line as its own event and opens issues from warning up", async () => {
    const stamp = Date.now();
    const line = (severity: string) =>
      JSON.stringify({ severity, body: `per-line ${severity} ${stamp}` });
    const response = await postLogs(
      `${["info", "debug", "warning", "error"].map(line).join("\n")}\n`,
      withKey(),
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { ids: string[] }).ids).toHaveLength(4);

    for (const severity of ["info", "debug", "warning", "error"]) {
      const item = await waitForEventListItem<LogEventItem>(
        testServer.baseUrl,
        (entry) => entry.event?.message === `per-line ${severity} ${stamp}`,
        20000,
        testServer.appId,
      );
      expect(item.itemTypes).toEqual(["event"]);
    }
    expect((await waitForIssue(`per-line warning ${stamp}`))!.level).toBe(
      "warning",
    );
    expect((await waitForIssue(`per-line error ${stamp}`))!.level).toBe(
      "error",
    );
    const issues = (await (
      await fetch(
        `${testServer.baseUrl}/api/apps/${testServer.appId}/issues?limit=100`,
        { headers: ADMIN_HEADERS },
      )
    ).json()) as { data: IssueRow[] };
    expect(
      issues.data.filter((issue) => /per-line (info|debug) /.test(issue.title)),
    ).toEqual([]);
  }, 60000);

  it("applies re-saved rules to the next push", async () => {
    const save = (environment: string, version: number) =>
      fetch(`${testServer.baseUrl}/api/apps/${testServer.appId}/log-config`, {
        method: "PUT",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          format: "json",
          regex: "",
          unmapped: "drop",
          version,
          mappings: [
            { target: "message", kind: "field", source: "body" },
            { target: "environment", kind: "constant", value: environment },
          ],
        }),
      });

    expect((await save("staging", 10)).status).toBe(200);
    const first = `rule check ${Date.now()}`;
    expect(
      (await postLogs(`${JSON.stringify({ body: first })}\n`, withKey()))
        .status,
    ).toBe(200);
    const staging = await waitForEventListItem<LogEventItem>(
      testServer.baseUrl,
      (entry) => entry.event?.message === first,
      20000,
      testServer.appId,
    );
    expect(staging.event?.environment).toBe("staging");

    expect((await save("production", 11)).status).toBe(200);
    const second = `rule check ${Date.now()}`;
    expect(
      (await postLogs(`${JSON.stringify({ body: second })}\n`, withKey()))
        .status,
    ).toBe(200);
    const production = await waitForEventListItem<LogEventItem>(
      testServer.baseUrl,
      (entry) => entry.event?.message === second,
      20000,
      testServer.appId,
    );
    expect(production.event?.environment).toBe("production");
  }, 40000);

  it("ingests logfmt logs as events and errors as issues", async () => {
    const config = await fetch(
      `${testServer.baseUrl}/api/apps/${testServer.appId}/log-config`,
      {
        method: "PUT",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          format: "logfmt",
          regex: "",
          unmapped: "drop",
          version: 2,
          mappings: [
            { target: "message", kind: "field", source: "msg" },
            {
              target: "level",
              kind: "field",
              source: "level",
              coerce: "level",
            },
            {
              target: "timestamp",
              kind: "field",
              source: "time",
              coerce: "timestamp",
            },
          ],
        }),
      },
    );
    expect(config.status).toBe(200);

    const lines = [
      `time=2026-10-28T23:01:02Z level=info msg="${INFO_BODY_LOGFMT}" svc=checkout`,
      `time=2026-10-28T23:02:11Z level=error msg="${ERROR_BODY_LOGFMT}" svc=orders`,
    ].join("\n");
    expect((await postLogs(`${lines}\n`, withKey())).status).toBe(200);

    const info = await waitForEventListItem<LogEventItem>(
      testServer.baseUrl,
      (entry) => entry.event?.message === INFO_BODY_LOGFMT,
      20000,
      testServer.appId,
    );
    expect(info.event?.level).toBe("info");

    const issue = await waitForIssue(ERROR_BODY_LOGFMT);
    expect(issue!.level).toBe("error");
  }, 40000);

  it("ingests regex logs as events and errors as issues", async () => {
    const config = await fetch(
      `${testServer.baseUrl}/api/apps/${testServer.appId}/log-config`,
      {
        method: "PUT",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          format: "regex",
          regex:
            "^(?<ts>\\S+ \\S+) \\[(?<level>\\w+)\\] (?<svc>[\\w-]+): (?<body>.*)$",
          unmapped: "drop",
          version: 3,
          mappings: [
            { target: "message", kind: "field", source: "body" },
            {
              target: "level",
              kind: "field",
              source: "level",
              coerce: "level",
            },
            {
              target: "timestamp",
              kind: "field",
              source: "ts",
              coerce: "timestamp",
            },
          ],
        }),
      },
    );
    expect(config.status).toBe(200);

    const lines = [
      `2026-10-28 23:01:02 [INFO] checkout: ${INFO_BODY_REGEX}`,
      `2026-10-28 23:02:11 [ERROR] orders: ${ERROR_BODY_REGEX}`,
    ].join("\n");
    expect((await postLogs(`${lines}\n`, withKey())).status).toBe(200);

    const info = await waitForEventListItem<LogEventItem>(
      testServer.baseUrl,
      (entry) => entry.event?.message === INFO_BODY_REGEX,
      20000,
      testServer.appId,
    );
    expect(info.event?.level).toBe("info");

    const issue = await waitForIssue(ERROR_BODY_REGEX);
    expect(issue!.level).toBe("error");
  }, 40000);
});
