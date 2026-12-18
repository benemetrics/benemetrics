import { describe, expect, it } from "bun:test";
import { callTree, exporterEnv, formatCost, formatMs } from "@/lib/llm";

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

  it("does not loop on spans that name each other as parents", () => {
    const rows = [
      span("p", "q", "2026-12-17T10:00:00.000Z"),
      span("q", "p", "2026-12-17T10:00:01.000Z"),
    ];
    expect(callTree(rows)).toEqual([]);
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
