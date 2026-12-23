import { describe, expect, it } from "bun:test";
import {
  callTree, compareArms, costBuckets, exporterEnv,
  formatCost, formatMs, parseMessages, scoreCurl,
  scoreText,
} from "@/lib/llm";

describe("formatCost", () => {
  it("shows a dash for an unpriced cost, never zero", () => {
    expect(formatCost(null)).toBe("—");
  });

  it("keeps four decimals for small costs and two for larger ones", () => {
    expect(formatCost(0)).toBe("$0.0000");
    expect(formatCost(0.004)).toBe("$0.0040");
    expect(formatCost(12.3456)).toBe("$12.35");
  });
});

describe("formatMs", () => {
  it("shows milliseconds under a second and seconds above", () => {
    expect(formatMs(850.4)).toBe("850 ms");
    expect(formatMs(1500)).toBe("1.5 s");
  });
});

describe("callTree", () => {
  const span = (spanId: string, parentSpanId: string, startedAt: string) => ({
    spanId,
    parentSpanId,
    startedAt,
  });

  it("orders spans depth first by start time, with each one's depth", () => {
    const rows = [
      span("c", "a", "2026-12-17T10:00:02.000Z"),
      span("b", "a", "2026-12-17T10:00:01.000Z"),
      span("d", "b", "2026-12-17T10:00:01.500Z"),
      span("a", "", "2026-12-17T10:00:00.000Z"),
    ];
    expect(callTree(rows).map(({ row, depth }) => [row.spanId, depth])).toEqual([
      ["a", 0],
      ["b", 1],
      ["d", 2],
      ["c", 1],
    ]);
  });

  it("keeps spans whose parents form a cycle, rooted at the earliest of them", () => {
    const rows = [
      span("p", "q", "2026-12-17T10:00:01.000Z"),
      span("q", "p", "2026-12-17T10:00:00.000Z"),
    ];
    expect(callTree(rows).map(({ row, depth }) => [row.spanId, depth])).toEqual([
      ["q", 0],
      ["p", 1],
    ]);
  });

  it("treats a span whose parent is not in the trace as a root", () => {
    const rows = [
      span("x", "gone", "2026-12-17T10:00:00.000Z"),
      span("y", "x", "2026-12-17T10:00:01.000Z"),
    ];
    expect(callTree(rows).map(({ row, depth }) => [row.spanId, depth])).toEqual([
      ["x", 0],
      ["y", 1],
    ]);
  });
});

describe("exporterEnv", () => {
  const key = "0123456789abcdef0123456789abcdef";

  it("points the HTTP exporters at the trace route with the key as a header", () => {
    for (const protocol of ["http/json", "http/protobuf"] as const) {
      const env = exporterEnv(protocol, "https://bm.example.com", key);
      expect(env).toContain("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=https://bm.example.com/api/1/otlp/v1/traces");
      expect(env).toContain(`OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=${protocol}`);
      expect(env).toContain(`OTEL_EXPORTER_OTLP_HEADERS=x-glitchlog-key=${key}`);
    }
  });

  it("points gRPC at the gRPC port of the same host, insecure over http", () => {
    const secure = exporterEnv("grpc", "https://bm.example.com", key);
    expect(secure).toContain("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=https://bm.example.com:4317");
    expect(secure).not.toContain("INSECURE");
    expect(exporterEnv("grpc", "http://localhost:31337", key)).toContain(
      "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=http://localhost:4317",
    );
    expect(exporterEnv("grpc", "http://localhost:31337", key)).toContain(
      "OTEL_EXPORTER_OTLP_TRACES_INSECURE=true",
    );
  });
});

describe("parseMessages", () => {
  it("reads the current GenAI message shape, with its parts", () => {
    expect(
      parseMessages(
        JSON.stringify([
          { role: "user", parts: [{ type: "text", content: "hi" }] },
          {
            role: "assistant",
            parts: [{ type: "tool_call", name: "search", arguments: { q: "x" } }],
          },
        ]),
      ),
    ).toEqual([
      { role: "user", text: "hi" },
      { role: "assistant", text: '{"type":"tool_call","name":"search","arguments":{"q":"x"}}' },
    ]);
  });

  it("reads the older shape, with a string or a list of text blocks as content", () => {
    expect(
      parseMessages(
        JSON.stringify([
          { role: "system", content: "be brief" },
          { role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] },
        ]),
      ),
    ).toEqual([
      { role: "system", text: "be brief" },
      { role: "user", text: "a\nb" },
    ]);
  });

  it("gives up on anything that is not a list of messages", () => {
    for (const value of ["", "plain prompt", "{}", "[]", '[{"content":"x"}]', "[1]"])
      expect(parseMessages(value)).toBeNull();
  });
});

describe("scoreText", () => {
  it("shows a category by its label and a number by its value", () => {
    expect(scoreText({ name: "tag", value: null, label: "hallucination" })).toBe("tag: hallucination");
    expect(scoreText({ name: "thumb", value: 1, label: "" })).toBe("thumb: 1");
    expect(scoreText({ name: "quality", value: 0.8333, label: "" })).toBe("quality: 0.83");
  });
});

describe("scoreCurl", () => {
  it("posts a score with the app's key", () => {
    const command = scoreCurl("https://bm.example", "abc123");
    expect(command).toContain("https://bm.example/api/1/llm/scores");
    expect(command).toContain("x-glitchlog-key: abc123");
    expect(command).toContain('"value":true');
  });
});

describe("compareArms", () => {
  const arm = (key: string, over: Partial<Parameters<typeof compareArms>[0][number]> = {}) => ({
    arm: key,
    calls: 10,
    traces: 5,
    errors: 1,
    inputTokens: 1000,
    outputTokens: 500,
    costUsd: 0.5,
    p95: 2000,
    scores: [{ name: "review", mean: 0.5, count: 4 }],
    ...over,
  });

  it("measures each arm per trace and per call, and against the baseline", () => {
    const rows = compareArms(
      [
        arm("control"),
        arm("v2", { calls: 20, traces: 10, errors: 1, costUsd: 0.5, p95: 3000, scores: [{ name: "review", mean: 0.75, count: 8 }] }),
      ],
      "control",
    );
    expect(rows[0]).toMatchObject({ arm: "control", errorRate: 0.1, costPerTrace: 0.1, tokensPerTrace: 300, p95: 2000, delta: null });
    expect(rows[1]).toMatchObject({ arm: "v2", errorRate: 0.05, costPerTrace: 0.05, tokensPerTrace: 150 });
    expect(rows[1]!.delta).toEqual({ errorRate: -0.5, costPerTrace: -0.5, p95: 0.5 });
    expect(rows[1]!.scores).toEqual({ review: { mean: 0.75, count: 8 } });
  });

  it("leaves a change blank when the baseline or the arm has no value to compare", () => {
    const rows = compareArms([arm("control", { costUsd: null, errors: 0 }), arm("v2", { costUsd: 1 })], "control");
    expect(rows[0]!.costPerTrace).toBeNull();
    expect(rows[1]!.delta).toEqual({ errorRate: null, costPerTrace: null, p95: 0 });
  });

  it("has no deltas when the baseline arm has no calls", () => {
    expect(compareArms([arm("v2")], "control")[0]!.delta).toBeNull();
  });
});

describe("costBuckets", () => {
  const now = Date.parse("2026-12-21T10:30:00Z");

  it("lists every hour from the window start to now, with zero where nothing was called", () => {
    const buckets = costBuckets(
      [{ key: "2026-12-21T08:00:00Z", costUsd: 0.5, calls: 3 }],
      Date.parse("2026-12-21T07:15:00Z"),
      now,
      "hour",
    );
    expect(buckets.map((bucket) => bucket.key)).toEqual([
      "2026-12-21T07:00:00Z",
      "2026-12-21T08:00:00Z",
      "2026-12-21T09:00:00Z",
      "2026-12-21T10:00:00Z",
    ]);
    expect(buckets.map((bucket) => [bucket.costUsd, bucket.calls])).toEqual([
      [0, 0],
      [0.5, 3],
      [0, 0],
      [0, 0],
    ]);
  });

  it("lists days as dates, and counts an unpriced bucket as zero cost but keeps its calls", () => {
    const buckets = costBuckets(
      [{ key: "2026-12-20", costUsd: null, calls: 2 }],
      Date.parse("2026-12-19T23:00:00Z"),
      now,
      "day",
    );
    expect(buckets.map((bucket) => bucket.key)).toEqual(["2026-12-19", "2026-12-20", "2026-12-21"]);
    expect(buckets[1]).toMatchObject({ costUsd: 0, calls: 2 });
  });
});
