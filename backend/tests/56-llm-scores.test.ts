/**
 * Scores travel POST -> NATS -> ClickHouse and are joined to the calls they
 * rate: the review filters, the score trends and the arms of a flag read them.
 */

import { describe, expect, it } from "bun:test";
import { ADMIN_HEADERS, handleFetch, startTestApp, TEST_ORIGIN, waitFor } from "./test-helpers";
import { llmSpan, postTrace, readApp, str } from "./support/llm-spans";

type Calls = { data: { traceId: string; spanId: string }[] };

const evaluation = (variant: string) => [
  {
    name: "feature_flag.evaluation",
    attributes: [str("feature_flag.key", "prompt-v"), str("feature_flag.result.variant", variant)],
  },
];

describe("LLM scores", () => {
  it("filters the calls by score and review, groups the scores, and reads the arms of a flag", async () => {
    const app = await startTestApp("ai");
    const now = Date.now();
    const [one, two, three] = [
      llmSpan({ startMs: now - 3_000, events: evaluation("a") }),
      llmSpan({ startMs: now - 2_000, events: evaluation("a") }),
      llmSpan({ startMs: now - 1_000, events: evaluation("b") }),
    ];
    await postTrace(app, [one, two, three]);
    const from = new Date(now - 86_400_000).toISOString();
    await waitFor(
      () => readApp<Calls>(app, `/llm/calls?from=${from}`),
      ({ data }) => data.length === 3,
    );

    for (const [span, value] of [[one, 5], [two, 2]] as const)
      expect(
        (
          await handleFetch(`${TEST_ORIGIN}/api/apps/${app.appId}/llm/scores`, {
            method: "POST",
            headers: ADMIN_HEADERS,
            body: JSON.stringify({ traceId: span.traceId, spanId: span.spanId, name: "quality", value }),
          })
        ).status,
      ).toBe(200);

    const trends = await waitFor(
      () => readApp<{ data: { name: string; scores: number; mean: number }[] }>(app, `/llm/scores/usage?from=${from}`),
      ({ data }) => data[0]?.scores === 2,
    );
    expect(trends.data).toMatchObject([{ name: "quality", scores: 2, mean: 3.5 }]);

    const spans = async (query: string) =>
      (await readApp<Calls>(app, `/llm/calls?from=${from}&${query}`)).data.map(({ spanId }) => spanId).sort();
    expect(await spans("score=quality&maxScore=3")).toEqual([two.spanId]);
    expect(await spans("reviewed=true")).toEqual([one.spanId, two.spanId].sort());
    expect(await spans("reviewed=false")).toEqual([three.spanId]);
    expect(await spans("score=quality")).toEqual([one.spanId, two.spanId].sort());
    expect(await spans("score=quality&maxScore=3&reviewed=true")).toEqual([two.spanId]);
    expect(await spans("score=quality&reviewed=false")).toEqual([]);
    expect(await spans("score=other")).toEqual([]);
    const reviewed = await readApp<{ data: { spanId: string; scores: { name: string; value: number }[] }[] }>(
      app,
      `/llm/calls?from=${from}&score=quality&maxScore=3`,
    );
    expect(reviewed.data).toMatchObject([{ spanId: two.spanId, scores: [{ name: "quality", value: 2 }] }]);

    const arms = await readApp<{ data: { arm: string; calls: number; traces: number }[] }>(
      app,
      `/llm/flags/prompt-v/arms?from=${from}`,
    );
    expect([...arms.data].sort((x, y) => x.arm.localeCompare(y.arm))).toMatchObject([
      { arm: "a", calls: 2, traces: 2 },
      { arm: "b", calls: 1, traces: 1 },
    ]);
  }, 60000);
});
