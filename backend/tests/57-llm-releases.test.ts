/**
 * The Releases page reads the usage and the scores of an AI app grouped by
 * release: every release of the window must come back, and the scores newest
 * release first, not in the order of the version strings.
 */

import { describe, expect, it } from "bun:test";
import {
  ADMIN_HEADERS, handleFetch, startTestApp, TEST_ORIGIN,
  waitFor,
} from "./test-helpers";
import { llmSpan, postTrace, readApp, str } from "./support/llm-spans";

describe("LLM releases", () => {
  it("returns more than twenty releases of usage, newest first, and the scores in that order", async () => {
    const app = await startTestApp("ai");
    const now = Date.now();
    const versions = Array.from({ length: 25 }, (_, i) => `v${i + 1}`);
    const spans = versions.map((version, i) => ({ version, span: llmSpan({ startMs: now - (25 - i) * 60_000 }) }));
    for (const { version, span } of spans) await postTrace(app, [span], [str("service.version", version)]);

    const from = new Date(now - 86_400_000).toISOString();
    const usage = await waitFor(
      () => readApp<{ data: { key: string }[] }>(app, `/llm/usage?from=${from}&groupBy=release`),
      ({ data }) => data.length >= 25,
    );
    expect(usage.data.map(({ key }) => key)).toEqual([...versions].reverse());

    for (const { span } of spans.filter(({ version }) => version === "v9" || version === "v10"))
      expect(
        (
          await handleFetch(`${TEST_ORIGIN}/api/apps/${app.appId}/llm/scores`, {
            method: "POST",
            headers: ADMIN_HEADERS,
            body: JSON.stringify({ traceId: span.traceId, spanId: span.spanId, name: "quality", value: 4 }),
          })
        ).status,
      ).toBe(200);
    const scores = await waitFor(
      () => readApp<{ data: { key: string }[] }>(app, `/llm/scores/usage?from=${from}&groupBy=release`),
      ({ data }) => data.length === 2,
    );
    expect(scores.data.map(({ key }) => key)).toEqual(["v10", "v9"]);
  }, 60000);
});
