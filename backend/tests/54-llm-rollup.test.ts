/**
 * The LLM calls travel OTLP -> NATS -> ClickHouse, and the hourly rollup the
 * long usage windows read is recomputed from them. A window of days must give
 * the figures of the calls themselves, a batch delivered twice counts once,
 * and a call older than the store accepts never enters.
 */

import { describe, expect, it } from "bun:test";
import { llmCallsDAO } from "clickhouse";
import { startTestApp, waitFor } from "./test-helpers";
import { llmSpan, postTrace, readApp } from "./support/llm-spans";

type Usage = {
  data: {
    key: string;
    firstSeen: string;
    lastSeen: string;
    calls: number;
    inputTokens: number;
    outputTokens: number;
    errors: number;
    p95: number;
  }[];
};

describe("LLM hourly rollup", () => {
  it("serves a window of days from the rollup with the figures of the calls", async () => {
    const app = await startTestApp("ai");
    const now = Math.floor(Date.now() / 1000) * 1000;
    const spans = Array.from({ length: 40 }, (_, i) =>
      llmSpan({
        startMs: now - (i + 1) * 3_600_000 - 300_000,
        latencyMs: i < 3 ? 60_000 : 100,
        failed: i === 5 || i === 6,
      }),
    );
    const tooOld = llmSpan({ startMs: now - 40 * 86_400_000 });
    expect((await postTrace(app, [...spans, tooOld])).status).toBe(200);
    expect((await postTrace(app, spans)).status).toBe(200);

    const from = new Date(now - 7 * 86_400_000).toISOString();
    const calls = await waitFor(
      () =>
        readApp<{ data: unknown[] }>(app, `/llm/calls?from=${from}&limit=100`),
      ({ data }) => data.length >= 40,
    );
    expect(calls.data).toHaveLength(40);

    await llmCallsDAO.reconcileHourly(new Date(now - 3_600_000).toISOString());
    const rolled = await readApp<Usage>(app, `/llm/usage?from=${from}`);
    const raw = await readApp<Usage>(app, `/llm/usage?from=${from}&groupBy=user`);
    for (const { data } of [rolled, raw])
      expect(data).toMatchObject([
        { calls: 40, inputTokens: 400, outputTokens: 200, errors: 2 },
      ]);
    const hourOf = (iso: string) => Math.floor(Date.parse(iso) / 3_600_000) * 3_600_000;
    expect(Date.parse(raw.data[0]!.lastSeen)).toBe(now - 3_600_000 - 300_000);
    expect(Date.parse(raw.data[0]!.firstSeen)).toBe(now - 40 * 3_600_000 - 300_000);
    expect(Date.parse(rolled.data[0]!.lastSeen)).toBe(hourOf(raw.data[0]!.lastSeen));
    expect(Date.parse(rolled.data[0]!.firstSeen)).toBe(hourOf(raw.data[0]!.firstSeen));
    expect(rolled.data[0]!.p95).toBeGreaterThan(59_000);
    expect(Math.abs(rolled.data[0]!.p95 - raw.data[0]!.p95)).toBeLessThan(600);

    const hourly = await readApp<Usage>(app, `/llm/usage?from=${from}&groupBy=hour`);
    expect(hourly.data).toHaveLength(40);
  }, 60000);
});
