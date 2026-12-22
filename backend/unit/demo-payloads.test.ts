import { describe, expect, it, mock } from "bun:test";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { unzipSync } from "fflate";
import { mapRecord } from "shared/log-pipeline";
import { extractEventId, parseEnvelope, usableEventId } from "../domain/envelope";
import { extractMetricSamples } from "../domain/metrics-samples";
import { mapsFromBundle } from "../source-maps";
import { parsePrometheusText } from "../domain/prometheus";
import {
  bundles,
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
import { artifactBundle } from "../../scripts/demo/sourcemaps";

const ctx = { release: "2.4.1", environment: "production", now: Date.UTC(2026, 11, 14, 12) };

describe("demo payloads", () => {
  it("writes envelopes the backend parses back into the same items, links a replay to its error, and sends a replay as a meta item and a recording of rrweb events", () => {
    {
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
    }
    {
      mock.clearAllMocks();
      const event = errorEvent(errorKinds[0]!, ctx, { replayId: "r".repeat(32) }) as any;
      expect(event.contexts.replay.replay_id).toBe("r".repeat(32));
    }
    {
      mock.clearAllMocks();
      const [meta, recording] = replayItems("r".repeat(32), 0, ctx) as any[];
      expect(meta.type).toBe("replay_event");
      expect(meta.payload.replay_id).toBe("r".repeat(32));
      expect(recording.type).toBe("replay_recording");
      expect(recording.payload.map((entry: { type: number }) => entry.type)).toContain(2);
    }
  });

  it("stores an error under the id its issue points to, with a usable id, a stack and the context the UI reads", () => {
    {
      const event = errorEvent(errorKinds[0]!, ctx) as Record<string, any>;
      const parsed = parseEnvelope(envelope([{ type: "event", payload: event }]))!;
      expect(extractEventId(parsed)).toBe(event.event_id);
    }
    {
      mock.clearAllMocks();
      for (const kind of errorKinds) {
        const event = errorEvent(kind, ctx) as Record<string, any>;
        expect(usableEventId(event.event_id)).toBe(true);
        expect(event.exception.values[0].type).toBe(kind.type);
        expect(event.exception.values[0].stacktrace.frames.length).toBeGreaterThan(1);
        expect(event.release).toBe("2.4.1");
        expect(event.user.email).toContain("@");
        expect(event.timestamp).toBe(ctx.now / 1000);
      }
    }
  });

  it("sends the web and server frames minified, each bundle's map restoring them, the mobile frames as they are, and packs a bundle the upload route reads back into one map for its release", () => {
    {
      for (const platform of ["frontend", "backend"] as const) {
        const bundle = bundles[platform];
        const map = new TraceMap(bundle.map);
        for (const kind of errorKinds.filter((kind) => kind.platform === platform)) {
          const event = errorEvent(kind, ctx) as Record<string, any>;
          const frames = event.exception.values[0].stacktrace.frames;
          frames.forEach((frame: Record<string, any>, index: number) => {
            expect(frame.filename).toBe(bundle.filename);
            expect(frame.context_line).toBeUndefined();
            const original = originalPositionFor(map, { line: frame.lineno, column: frame.colno - 1 });
            expect([original.source, original.line]).toEqual([kind.frames[index]![0], kind.frames[index]![2]]);
          });
        }
      }
    }
    {
      mock.clearAllMocks();
      for (const kind of errorKinds.filter((kind) => kind.platform === "mobile")) {
        const frames = (errorEvent(kind, ctx) as Record<string, any>).exception.values[0].stacktrace.frames;
        expect(frames.map((frame: Record<string, any>) => frame.filename)).toEqual(kind.frames.map(([file]) => file));
        expect(frames.at(-1).context_line).toBeTruthy();
      }
    }
    {
      mock.clearAllMocks();
      for (const platform of ["frontend", "backend"] as const) {
        const maps = mapsFromBundle(unzipSync(artifactBundle(bundles[platform])), "2.4.1", null);
        if (typeof maps === "string") throw new Error(maps);
        expect(maps).toHaveLength(1);
        expect(maps[0]!.release).toBe("2.4.1");
        expect(maps[0]!.filename).toBe(`${bundles[platform].artifact}.map`);
      }
    }
  });

  it("groups one kind into one issue and tells the kinds apart, builds a timed transaction with a trace and child spans, and counts a started and a crashed session per release", () => {
    {
      const title = (kind: (typeof errorKinds)[number]) => {
        const { type, value } = (errorEvent(kind, ctx) as any).exception.values[0];
        return `${type}: ${value}`;
      };
      expect(title(errorKinds[0]!)).toBe(title(errorKinds[0]!));
      expect(new Set(errorKinds.map(title)).size).toBe(errorKinds.length);
    }
    {
      mock.clearAllMocks();
      const item = transaction("GET /api/cart", ctx, 180) as any;
      expect(item.type).toBe("transaction");
      expect(item.timestamp - item.start_timestamp).toBeCloseTo(0.18);
      expect(item.contexts.trace.trace_id).toMatch(/^[0-9a-f]{32}$/);
      expect(item.spans.length).toBeGreaterThan(0);
      expect(item.spans[0].parent_span_id).toBe(item.contexts.trace.span_id);
    }
    {
      mock.clearAllMocks();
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
    }
  });

  it("picks an error kind of the app's platform, the frequent ones more often, and times a transaction of the platform with vitals only on the frontend", () => {
    {
      const counts = new Map<string, number>();
      for (let index = 0; index < 2000; index += 1) {
        const kind = pickKind("backend");
        expect(kind.platform).toBe("backend");
        counts.set(kind.type, (counts.get(kind.type) ?? 0) + 1);
      }
      expect(counts.get("ConnectionError")!).toBeGreaterThan(counts.get("Error") ?? 0);
    }
    {
      mock.clearAllMocks();
      expect((randomTransaction("frontend", ctx) as any).measurements.lcp.value).toBeGreaterThan(0);
      expect((randomTransaction("backend", ctx) as any).measurements).toBeUndefined();
      expect(String((randomTransaction("backend", ctx) as any).transaction)).toMatch(/^(GET|POST) \/api\//);
    }
  });

  it("builds feedback, writes log lines the saved log setup maps, and Prometheus text the push route reads without the series it drops", async () => {
    {
      expect((feedback("e".repeat(32), ctx) as any).message.length).toBeGreaterThan(0);
    }
    {
      mock.clearAllMocks();
      const mapped = mapRecord(logLine(ctx, "error"), logConfig, new Date(ctx.now).toISOString());
      expect(mapped.status).not.toBe("fail");
      expect(mapped.record["level"]).toBe("error");
      expect(String(mapped.record["message"]).length).toBeGreaterThan(0);
      expect((mapped.record["tags"] as Record<string, string>)["service"]).toBeTruthy();
    }
    {
      mock.clearAllMocks();
      const samples = parsePrometheusText(
        metricsText({ ctx, tick: 7 }).split("\n"),
      );
      const names = new Set(samples.map(({ metric }) => metric));
      expect(names).toContain("demo_http_requests_total");
      expect(names).toContain("demo_queue_depth");
      expect(samples.find(({ metric }) => metric === "demo_http_requests_total")?.tags["route"]).toBeTruthy();
    }
  });
});
