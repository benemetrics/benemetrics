import { describe, expect, it } from "bun:test";
import { baselineTargets, newPipeline } from "shared/log-pipeline";
import { assignSource, kubernetesYaml, mappingRows, pipelineFor } from "@/lib/log-setup";
import { availableSources, runBatch } from "shared/log-pipeline";

describe("single-app log setup", () => {
  it("starts from the default pipeline and drops mappings to unknown targets", () => {
    const fresh = pipelineFor(null);
    expect(availableSources(fresh)).toContain("body");
    expect(runBatch(fresh).results.length).toBe(1);
    const saved = pipelineFor({
      format: "logfmt",
      regex: "",
      unmapped: "preserve",
      version: 3,
      mappings: [
        { target: "message", kind: "field", source: "msg" },
        { target: "retired_field", kind: "constant", value: "x" },
      ],
    });
    expect(saved.format).toBe("logfmt");
    expect(saved.version).toBe(3);
    expect(saved.mappings.map((m) => m.target)).toEqual(["message"]);
    expect(saved.samples).toBe(fresh.samples);
  });
  it("places the platform-required fields before optional source fields", () => {
    const rows = mappingRows(newPipeline("default", "log-mapping"), [
      "zone",
      "body",
      "severity",
      "ts",
    ]);
    expect(rows.slice(0, 3).map((r) => r.target)).toEqual(["message", "level", "timestamp"]);
    expect(rows.slice(0, 3).every((r) => r.required)).toBe(true);
    expect(rows[3]).toEqual({ source: "zone", target: "", required: false });
  });
  it("keeps required fields and their requirements platform-owned", () => {
    const p = newPipeline("default", "log-mapping");
    p.targets = [];
    const mapped = assignSource(p, "message", "body");
    expect(mapped.targets).toEqual(baselineTargets());
    expect(assignSource(mapped, "custom-field", "body")).toBe(mapped);
  });
  it("ships raw log lines to the app endpoint using its public-key auth header", () => {
    const yaml = kubernetesYaml("https://public-key-123@ingest.example.com/4821");
    expect(yaml).toContain('uri: "https://ingest.example.com/api/4821/logs"');
    // Batches fit the endpoint's 100-line, 1 MiB limits.
    expect(yaml).toContain("max_events: 100");
    expect(yaml).toContain("max_bytes: 1000000");
    expect(yaml).toContain('public-key: "public-key-123"');
    expect(yaml).toContain('X-Glitchlog-Key: "${BENEMETRICS_KEY}"');
    expect(yaml).toContain("codec: text");
    expect(yaml).toContain("secretKeyRef:");
  });
});
