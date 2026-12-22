/**
 * A failed span of any app raises an issue through the same pipeline as an
 * SDK error: OTLP -> NATS -> ClickHouse issue events -> issue stats. The same
 * span sent twice is one event, whatever the table has merged by then.
 */

import { describe, expect, it } from "bun:test";
import { chQuery } from "clickhouse/client";
import { raw } from "clickhouse/params";
import { issueEvents } from "clickhouse/schema/events";
import { startTestApp, waitFor } from "./test-helpers";
import { llmSpan, postTrace, readApp, str } from "./support/llm-spans";

type Issues = {
  data: { title: string; eventCount: number; level: string }[];
};

describe("issues from failed spans", () => {
  it("raises one issue for a failed span of a backend app, counting a repeated span once", async () => {
    const app = await startTestApp("backend");
    const resource = [str("service.version", "2.0.0"), str("deployment.environment", "prod")];
    const failed = llmSpan({ startMs: Date.now() - 5_000, failed: true });
    const worked = llmSpan({ startMs: Date.now() - 4_000 });
    expect((await postTrace(app, [failed, worked], resource)).status).toBe(200);

    const first = await waitFor(
      () => readApp<Issues>(app, "/issues"),
      ({ data }) => data.length > 0,
    );
    expect(first.data).toMatchObject([
      { title: "RateLimitError: chat gpt-4o failed", level: "error", eventCount: 1 },
    ]);

    expect((await postTrace(app, [failed], resource)).status).toBe(200);
    await waitFor(
      () =>
        chQuery<{ stored: string }>(
          raw(
            `SELECT count() AS stored FROM ${issueEvents.qualifiedName} WHERE appId = {appId:String}`,
            { appId: app.appId },
          ),
        ),
      (rows) => Number(rows[0]?.stored) >= 2,
      5000,
    );
    const again = await readApp<Issues>(app, "/issues");
    expect(again.data).toHaveLength(1);
    expect(again.data[0]!.eventCount).toBe(1);

    const byRelease = await readApp<Issues>(app, "/issues?releases=2.0.0");
    expect(byRelease.data).toHaveLength(1);
    expect((await readApp<Issues>(app, "/issues?releases=9.9.9")).data).toEqual([]);
  }, 60000);
});
