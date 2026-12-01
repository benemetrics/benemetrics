import { describe, expect, it } from "bun:test";
import { mapRecord, newPipeline, runBatch, suggestMappings } from "shared/log-pipeline";

const NOW = "2026-11-06T00:00:00.000Z";

describe("log mapping", () => {
  it("maps JSON paths, coerces level and nests tags", () => {
    const p = newPipeline("a", "a");
    const r = mapRecord(
      `{"ts":"2026-10-28T23:01:02Z","severity":"ERROR","body":"payment failed","service":{"name":"checkout"}}`,
      p,
      NOW,
    );
    expect(r.record).toMatchObject({
      message: "payment failed",
      level: "error",
      timestamp: "2026-10-28T23:01:02.000Z",
      tags: { service: "checkout" },
    });
    expect(r.status).toBe("pass");
  });
  it("marks missing timestamp as defaulted to receipt time", () => {
    const r = mapRecord(`{"severity":"fatal","body":"x"}`, newPipeline("a", "a"), NOW);
    expect(r.status).toBe("defaulted");
    expect(r.defaulted).toContain("timestamp");
    expect(r.record["timestamp"]).toBe(NOW);
  });
  it("fails a record missing message and flags unknown title", () => {
    const r = mapRecord(`{"severity":"error"}`, newPipeline("a", "a"), NOW);
    expect(r.status).toBe("fail");
    expect(r.unknownTitle).toBe(true);
  });
  it("explains invalid input and no-match", () => {
    expect(mapRecord("nope", newPipeline("a", "a")).errors[0]).toMatch(/Not valid input/);
    expect(mapRecord("garbage", newPipeline("b", "b", "regex")).errors[0]).toMatch(/No match/);
  });
  it("preserves unmapped fields only when enabled", () => {
    const p = { ...newPipeline("a", "a"), unmapped: "preserve" as const };
    expect(mapRecord(`{"body":"x","zone":"eu"}`, p).record["extra"]).toEqual({ zone: "eu" });
    expect(
      mapRecord(`{"body":"x","zone":"eu"}`, newPipeline("a", "a")).record["extra"],
    ).toBeUndefined();
  });
  it("applies constants", () => {
    const p = newPipeline("a", "a");
    p.mappings.push({ target: "environment", kind: "constant", value: "production" });
    expect(mapRecord(`{"body":"x"}`, p).record["environment"]).toBe("production");
  });
  it("keeps existing mappings on format change and suggests only unmapped", () => {
    const p = { ...newPipeline("a", "a"), format: "logfmt" as const };
    const r = suggestMappings(
      { ...p, mappings: [{ target: "message", kind: "field", source: "body" }] },
      ["msg", "level", "svc"],
    );
    expect(r.pipeline.mappings.find((m) => m.target === "message")?.source).toBe("body");
    expect(r.kept).toContain("message");
    expect(r.suggested).toContain("level");
  });
  it("summarizes the default JSON example record by record", () => {
    const b = runBatch(newPipeline("a", "a"), NOW);
    // Full record; record without extras; no timestamp (receipt time);
    // no message; not JSON.
    expect(b.results.map((result) => result.status)).toEqual([
      "pass",
      "pass",
      "defaulted",
      "fail",
      "fail",
    ]);
    expect(b).toMatchObject({ passed: 2, defaulted: 1, failed: 2 });
  });
});
