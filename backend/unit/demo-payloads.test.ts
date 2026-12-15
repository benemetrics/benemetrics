import { describe, expect, it } from "bun:test";
import { mapRecord } from "shared/log-pipeline";
import { parseEnvelope, usableEventId } from "../domain/envelope";
import { extractMetricSamples } from "../domain/metrics-samples";
import { parsePrometheusText } from "../domain/prometheus";
import {
  envelope,
  errorEvent,
  errorKinds,
  feedback,
  logConfig,
  logLine,
  metricsText,
  pickKind,
  randomTransaction,
  replayItems,
  session,
  transaction,
} from "../../scripts/demo/payloads";

const ctx = { release: "2.4.1", environment: "production", now: Date.UTC(2026, 11, 14, 12) };

describe("demo payloads", () => {
  it("writes envelopes the backend parses back into the same items", () => {
    const parsed = parseEnvelope(
      envelope([
        { type: "event", payload: { message: "a" } },
        { type: "session", payload: { sid: "s" } },
      ]),
    );
    expect(parsed?.items.map((item) => [item.header.type, item.payload])).toEqual([
      ["event", { message: "a" }],
      ["session", { sid: "s" }],
    ]);
  });

  it("builds an error with a usable id, a stack and the context the UI reads", () => {
    for (const kind of errorKinds) {
      const event = errorEvent(kind, ctx) as Record<string, any>;
      expect(usableEventId(event.event_id)).toBe(true);
      expect(event.exception.values[0].type).toBe(kind.type);
      expect(event.exception.values[0].stacktrace.frames.length).toBeGreaterThan(1);
      expect(event.release).toBe("2.4.1");
      expect(event.user.email).toContain("@");
      expect(event.timestamp).toBe(ctx.now / 1000);
    }
  });

  it("groups one kind into one issue and tells the kinds apart", () => {
    const title = (kind: (typeof errorKinds)[number]) => {
      const { type, value } = (errorEvent(kind, ctx) as any).exception.values[0];
      return `${type}: ${value}`;
    };
    expect(title(errorKinds[0]!)).toBe(title(errorKinds[0]!));
    expect(new Set(errorKinds.map(title)).size).toBe(errorKinds.length);
  });

  it("links a replay to its error", () => {
    const event = errorEvent(errorKinds[0]!, ctx, { replayId: "r".repeat(32) }) as any;
    expect(event.contexts.replay.replay_id).toBe("r".repeat(32));
  });

  it("builds a timed transaction with a trace and child spans", () => {
    const item = transaction("GET /api/cart", ctx, 180) as any;
    expect(item.type).toBe("transaction");
    expect(item.timestamp - item.start_timestamp).toBeCloseTo(0.18);
    expect(item.contexts.trace.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(item.spans.length).toBeGreaterThan(0);
    expect(item.spans[0].parent_span_id).toBe(item.contexts.trace.span_id);
  });

  it("counts a started and a crashed session per release", () => {
    const samples = extractMetricSamples({
      projectId: "p",
      appId: "a",
      eventId: "e",
      receivedAt: new Date(ctx.now).toISOString(),
      items: parseEnvelope(
        envelope([
          { type: "session", payload: session("ok", ctx, true) },
          { type: "session", payload: session("crashed", ctx, true) },
        ]),
      )!.items,
    });
    expect(samples.filter(({ metric }) => metric === "session_started_unique")).toHaveLength(2);
    expect(samples.filter(({ metric }) => metric === "session_crashed_unique")).toHaveLength(1);
  });

  it("sends a replay as a meta item and a recording of rrweb events", () => {
    const [meta, recording] = replayItems("r".repeat(32), 0, ctx) as any[];
    expect(meta.type).toBe("replay_event");
    expect(meta.payload.replay_id).toBe("r".repeat(32));
    expect(recording.type).toBe("replay_recording");
    expect(recording.payload.map((entry: { type: number }) => entry.type)).toContain(2);
  });

  it("picks an error kind of the app's platform, the frequent ones more often", () => {
    const counts = new Map<string, number>();
    for (let index = 0; index < 2000; index += 1) {
      const kind = pickKind("backend");
      expect(kind.platform).toBe("backend");
      counts.set(kind.type, (counts.get(kind.type) ?? 0) + 1);
    }
    expect(counts.get("ConnectionError")!).toBeGreaterThan(counts.get("Error") ?? 0);
  });

  it("times a transaction of the platform, with vitals only on the frontend", () => {
    expect((randomTransaction("frontend", ctx) as any).measurements.lcp.value).toBeGreaterThan(0);
    expect((randomTransaction("backend", ctx) as any).measurements).toBeUndefined();
    expect(String((randomTransaction("backend", ctx) as any).transaction)).toMatch(/^(GET|POST) \/api\//);
  });

  it("builds feedback", () => {
    expect((feedback("e".repeat(32), ctx) as any).message.length).toBeGreaterThan(0);
  });

  it("writes log lines the saved log setup maps", () => {
    const mapped = mapRecord(logLine(ctx, "error"), logConfig, new Date(ctx.now).toISOString());
    expect(mapped.status).not.toBe("fail");
    expect(mapped.record["level"]).toBe("error");
    expect(String(mapped.record["message"]).length).toBeGreaterThan(0);
    expect((mapped.record["tags"] as Record<string, string>)["service"]).toBeTruthy();
  });

  it("writes Prometheus text the scraper reads, without the series it drops", async () => {
    const samples = await parsePrometheusText(
      metricsText({ ctx, tick: 7 }).split("\n"),
      ["demo_"],
    );
    const names = new Set(samples.map(({ metric }) => metric));
    expect(names).toContain("demo_http_requests_total");
    expect(names).toContain("demo_queue_depth");
    expect(samples.find(({ metric }) => metric === "demo_http_requests_total")?.tags["route"]).toBeTruthy();
  });
});
