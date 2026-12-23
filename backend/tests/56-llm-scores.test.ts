/**
 * Scores travel POST -> NATS -> ClickHouse and are joined to the calls they
 * rate: the review filters, the score trends and the arms of a flag read them.
 */

import { describe, expect, it } from "bun:test";
import {
  ADMIN_HEADERS, handleFetch, startTestApp, TEST_ORIGIN,
  waitFor,
} from "./test-helpers";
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
    const reviewed = await readApp<{ data: Record<string, unknown>[] }>(
      app,
      `/llm/calls?from=${from}&score=quality&maxScore=3`,
    );
    expect(reviewed.data).toMatchObject([{ spanId: two.spanId }]);
    expect(reviewed.data[0]).not.toHaveProperty("scores");

    type Scores = { data: { traceId: string; spanId: string; name: string; value: number }[]; nextCursor: string | null };
    const ids = [one, two, three].map(({ traceId }) => traceId).join(",");
    const read = await readApp<Scores>(app, `/llm/scores?traceIds=${ids}`);
    expect(read.data.map(({ spanId, name, value }) => ({ spanId, name, value })).sort((x, y) => x.value - y.value)).toEqual([
      { spanId: two.spanId, name: "quality", value: 2 },
      { spanId: one.spanId, name: "quality", value: 5 },
    ]);
    expect(read.nextCursor).toBeNull();
    const first = await readApp<Scores>(app, `/llm/scores?traceIds=${ids}&limit=1`);
    expect(first.data).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await readApp<Scores>(app, `/llm/scores?traceIds=${ids}&limit=1&cursor=${first.nextCursor}`);
    expect(second.data).toHaveLength(1);
    expect(second.data[0]!.spanId).not.toBe(first.data[0]!.spanId);
    expect(second.nextCursor).toBeNull();
    expect(await readApp<Scores>(app, `/llm/scores?traceIds=${three.traceId}`)).toEqual({ data: [], nextCursor: null });
    const trace = await readApp<{ data: Record<string, unknown>[] }>(app, `/llm/traces/${one.traceId}`);
    expect(trace.data).toHaveLength(1);
    expect(trace.data[0]).not.toHaveProperty("scores");

    const armScores = await readApp<{ data: { key: string; name: string; scores: number; mean: number }[] }>(
      app,
      `/llm/scores/usage?from=${from}&groupBy=arm&flag=prompt-v`,
    );
    expect(armScores.data).toMatchObject([{ key: "a", name: "quality", scores: 2, mean: 3.5 }]);
    const arms = await readApp<{ data: { arm: string; calls: number; traces: number }[] }>(
      app,
      `/llm/flags/prompt-v/arms?from=${from}`,
    );
    expect(arms.data[0]).not.toHaveProperty("scores");
    expect([...arms.data].sort((x, y) => x.arm.localeCompare(y.arm))).toMatchObject([
      { arm: "a", calls: 2, traces: 2 },
      { arm: "b", calls: 1, traces: 1 },
    ]);
  }, 60000);
});
