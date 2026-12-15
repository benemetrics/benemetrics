/**
 * Ingestion throughput: 10,000 events go through the real path (HTTP ingest,
 * NATS, ClickHouse and the issue tracker) and every one must be stored,
 * indexed and grouped within three seconds.
 */

import { describe, it, expect } from "bun:test";
import { chQuery } from "clickhouse/client";
import { raw } from "clickhouse/params";
import {
  ADMIN_HEADERS,
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
  waitFor,
} from "./test-helpers";

const EVENTS = 10_000;
const ISSUES = 20;
const IN_FLIGHT = 1000;
const BUDGET_MS = 3000;

async function count(sql: string, params: Record<string, string>): Promise<number> {
  const [row] = await chQuery<{ count: string }>(raw(sql, params));
  return Number(row?.count ?? 0);
}

describe("Ingestion throughput", () => {
  it(
    `accepts, stores and groups ${EVENTS} events in time`,
    async () => {
      const app = await startTestApp();
      const url = `${TEST_ORIGIN}/api/1/envelope/?sentry_key=${app.publicKey}`;
      const send = async (index: number): Promise<number> => {
        const eventId = crypto.randomUUID();
        const response = await fetch(url, {
          method: "POST",
          body: [
            JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }),
            JSON.stringify({ type: "event" }),
            JSON.stringify({
              event_id: eventId,
              level: "error",
              platform: "frontend",
              timestamp: Date.now() / 1000,
              exception: {
                values: [
                  {
                    type: "TypeError",
                    value: `throughput ${index % ISSUES}`,
                    stacktrace: {
                      frames: [
                        {
                          filename: `app-${index % ISSUES}.js`,
                          function: "run",
                          lineno: 10,
                          colno: 5,
                          in_app: true,
                        },
                      ],
                    },
                  },
                ],
              },
            }),
          ].join("\n"),
        });
        await response.arrayBuffer();
        return response.status;
      };

      const started = performance.now();
      let next = 0;
      const statuses: number[] = [];
      await Promise.all(
        Array.from({ length: IN_FLIGHT }, async () => {
          while (next < EVENTS) statuses.push(await send(next++));
        }),
      );
      const accepted = performance.now() - started;

      expect(statuses).toHaveLength(EVENTS);
      expect(statuses.filter((status) => status !== 200)).toEqual([]);

      const where = "WHERE appId = {appId:String}";
      const stored = await waitFor(
        () =>
          Promise.all([
            count(`SELECT uniqExact(id) AS count FROM benemetrics_events ${where}`, { appId: app.appId }),
            count(`SELECT uniqExact(eventId) AS count FROM benemetrics_issue_events ${where}`, {
              appId: app.appId,
            }),
          ]),
        ([events, indexed]) => events === EVENTS && indexed === EVENTS,
        BUDGET_MS,
      );
      const everything = performance.now() - started;

      const issues = await waitFor(
        async () =>
          (
            (await (
              await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/issues?limit=100`, {
                headers: ADMIN_HEADERS,
              })
            ).json()) as { data: Array<{ eventCount: number }> }
          ).data,
        (data) => data.length === ISSUES && data.reduce((sum, issue) => sum + issue.eventCount, 0) === EVENTS,
        BUDGET_MS,
      );
      const grouped = performance.now() - started;

      console.log(
        `ingestion of ${EVENTS} events: accepted in ${accepted.toFixed(0)}ms, stored and indexed in ${everything.toFixed(0)}ms, grouped in ${grouped.toFixed(0)}ms`,
      );
      expect(stored).toEqual([EVENTS, EVENTS]);
      expect(issues).toHaveLength(ISSUES);
      expect(accepted).toBeLessThan(BUDGET_MS);
      expect(grouped).toBeLessThan(BUDGET_MS);
    },
    180_000,
  );
});
