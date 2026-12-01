/**
 * E2E Test: Event detail stack trace (real UI) — source maps + frame order.
 *
 * Locks in the ingest-time symbolication contract in a real browser:
 *   - a source map is uploaded for a release by the real sentry-cli
 *     (upload token scoped to the app)
 *   - a minified event for that release is ingested
 *   - the event detail page shows the RESOLVED position instead of the
 *     minified one, no source snippet (sourcesContent is never stored),
 *     and lists the crash frame first (SDK frames arrive oldest-first).
 *
 * Provisioning goes through the admin API; the SPA is served from the
 * same server root.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  app,
  ADMIN_JWT,
  primeSession,
  makeApiRequest,
  uploadWithSentryCli,
} from "./test-helpers";
const adminRequest = makeApiRequest(() => baseUrl);
import { waitForTextInUI } from "./ui-helpers";
const RELEASE = "ui-1.0.0";

// Same fixture as e2e/80: generated (1,1) -> app.ts (1,1),
// generated (2,1) -> app.ts (2,1). The upload drops sourcesContent, so no
// snippet may reach the UI.
const SOURCE_MAP = {
  version: 3,
  file: "app.js",
  sources: ["app.ts"],
  sourcesContent: ["function boom() {\n  throw new Error('boom');\n}\n"],
  names: [],
  mappings: "AAAA;AACA",
};

let baseUrl = "";
let view: Bun.WebView;
let appRecord: { id: string; publicKey: string };

async function waitForIssue(timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  let lastBody: unknown = null;
  while (Date.now() - start < timeoutMs) {
    const response = await adminRequest(
      "GET",
      `/api/apps/${appRecord.id}/issues`,
    );
    const body = (await response.json()) as {
      data?: Array<{ status: string }>;
    };
    lastBody = body;
    if (body.data?.some((issue) => issue.status === "unresolved")) return;
    await Bun.sleep(100);
  }
  throw new Error(
    `issue never showed up as unresolved: ${JSON.stringify(lastBody)}`,
  );
}

interface FrameRow {
  strong: string;
  small: string;
  code: string;
}

async function readFrameRows(): Promise<FrameRow[]> {
  return (
    ((await view.evaluate(`(() => {
      const frames = Array.from(
        document.querySelectorAll("div.rounded-lg.border.bg-code > div.border-b"),
      );
      return frames.map((frame) => {
        const strong =
          frame.querySelector("span.text-warning")?.textContent ?? "";
        const location = Array.from(frame.querySelectorAll("span"))
          .map((span) => span.textContent || "")
          .find((text) => text.trim().startsWith("(")) ?? "";
        const code = frame.querySelector("pre")?.innerText ?? "";
        return {
          strong,
          small: location.replace(/[()]/g, "").trim(),
          code,
        };
      }).filter((row) => row.strong || row.small);
    })()`)) as FrameRow[]) ?? []
  );
}

async function waitForFrames(
  check: (rows: FrameRow[]) => boolean,
  timeoutMs = 15000,
): Promise<FrameRow[]> {
  const start = Date.now();
  let rows: FrameRow[] = [];
  while (Date.now() - start < timeoutMs) {
    rows = await readFrameRows();
    if (check(rows)) return rows;
    await Bun.sleep(400);
  }
  const shot = await view.screenshot();
  await Bun.write("/tmp/e2e-event-detail-frames-failure.png", shot);
  throw new Error(`stack frames never matched; got ${JSON.stringify(rows)}`);
}

describe("Event detail stack trace — symbolication in the real UI", () => {
  beforeAll(async () => {
    app.listen(0);
    const server = (app as any).server;
    baseUrl = `http://localhost:${server.port}`;

    const project = (await (
      await adminRequest("POST", "/api/projects", {
        name: `Symbolicated UI ${Date.now()}`,
      })
    ).json()) as { id: string };

    appRecord = (await (
      await adminRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "web",
        platform: "frontend",
      })
    ).json()) as { id: string; publicKey: string };
    const token = (await (
      await adminRequest(
        "POST",
        `/api/apps/${appRecord.id}/source-map-token/rotate`,
      )
    ).json()) as { token: string };

    // The real sentry-cli uploads the build, as CI would.
    const upload = await uploadWithSentryCli({
      baseUrl,
      token: token.token,
      release: RELEASE,
      urlPrefix: "~/dist",
      files: {
        "app.js":
          "function a(){\nthrow new Error('boom')}\n//# sourceMappingURL=app.js.map\n",
        "app.js.map": JSON.stringify(SOURCE_MAP),
      },
    });
    expect(upload.output).toContain("File processing complete");
    expect(upload.exitCode).toBe(0);

    // Minified event: frames arrive oldest-first, crash site last.
    const ingested = await fetch(
      `${baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(appRecord.publicKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_id: crypto.randomUUID(),
          level: "error",
          release: RELEASE,
          exception: {
            values: [
              {
                type: "TypeError",
                value: "boom",
                stacktrace: {
                  frames: [
                    {
                      filename: "app.js",
                      lineno: 1,
                      colno: 1,
                      function: "outer",
                    },
                    {
                      filename: "app.js",
                      lineno: 2,
                      colno: 1,
                      function: "boom",
                    },
                  ],
                },
              },
            ],
          },
        }),
      },
    );
    expect(ingested.ok).toBe(true);
    await waitForIssue();

    const issuesUrl = `${baseUrl}/projects/${project.id}/apps/${appRecord.id}`;
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    // This suite is about symbolication, not the login round-trip, so seed
    // the admin credential directly.
    await primeSession(view, baseUrl, ADMIN_JWT);
    await view.navigate(issuesUrl);
    await waitForTextInUI(view, "Issues", 20000);
  });

  afterAll(async () => {
    await view?.close();
    (app as any).server?.stop(true);
  });

  it("shows resolved, crash-first frames without source code", async () => {
    await waitForTextInUI(view, "boom");

    // The row itself must have rendered before clicking it.
    const deadline = Date.now() + 15000;
    let clicked = false;
    while (!clicked && Date.now() < deadline) {
      clicked =
        (await view.evaluate(`(() => {
          const rows = Array.from(document.querySelectorAll("button"))
            .filter((el) => (el.className || "").includes("w-full"));
          const row = rows.find((el) => (el.textContent || "").includes("boom"));
          if (!row) return false;
          row.click();
          return true;
        })()`)) ?? false;
      if (!clicked) await Bun.sleep(200);
    }
    expect(clicked).toBe(true);

    await waitForTextInUI(view, "Stack trace");
    const rows = await waitForFrames(
      (list) => list.length >= 2 && (list[0]?.small ?? "").includes("app.ts:2"),
    );

    // The crash frame sits on top and shows the position resolved through
    // the uploaded source map (not the minified app.js:2), and no source
    // snippet.
    expect(rows[0]!.strong).toContain("boom");
    expect(rows[0]!.small).toContain("app.ts:2");
    expect(rows[0]!.code).toBe("");

    const outer = rows.find((row) => row.strong.includes("outer"));
    expect(outer).toBeDefined();
    expect(outer!.small).toContain("app.ts:1");
    expect(outer!.code).toBe("");
  }, 30000);
});
