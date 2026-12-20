import { describe, expect, it } from "bun:test";
import type { Platform } from "shared/apps";
import { dsnLabel, visibleAppTabs } from "@/lib/app-tabs";

const labels = (app: { platform: Platform }) => visibleAppTabs(app).map((t) => t.label);

describe("App tab bar by platform", () => {
  it("hides releases for service apps", () => {
    expect(labels({ platform: "service" })).not.toContain("Releases");
  });

  it("shows releases for SDK apps", () => {
    for (const platform of ["frontend", "backend", "mobile"] as const) {
      expect(labels({ platform })).toContain("Releases");
    }
  });

  it("keeps setup tabs service-only", () => {
    expect(labels({ platform: "service" })).toEqual(
      expect.arrayContaining(["Log setup", "Metrics setup"]),
    );
    expect(labels({ platform: "backend" })).not.toContain("Log setup");
    expect(labels({ platform: "backend" })).not.toContain("Metrics setup");
  });

  it("always shows issues, events, performance and alerts", () => {
    for (const platform of ["service", "frontend"] as const) {
      expect(labels({ platform })).toEqual(
        expect.arrayContaining(["Issues", "Events", "Performance", "Alerts"]),
      );
      expect(labels({ platform })).not.toContain("AI");
    }
  });

  it("calls the ingest address a log ingest URL only for service apps", () => {
    expect(dsnLabel({ platform: "service" })).toBe("Log ingest URL");
    for (const platform of ["frontend", "backend", "mobile"] as const) {
      expect(dsnLabel({ platform })).toBe("DSN");
    }
  });
});
