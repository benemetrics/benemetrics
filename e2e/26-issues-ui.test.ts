/**
 * E2E Test: Issues page (real UI) — resolve/reopen flow.
 *
 * The Issues page is backed by the admin issues API (not client-side
 * grouping); this locks in the full loop in a real browser:
 *   - an ingested error shows up as an unresolved issue row
 *   - "Resolve" removes it from the unresolved filter and flips the backend
 *     status (which arms the "regression" alert trigger)
 *   - the resolved filter lists it again with a "Reopen" action
 *   - "Reopen" flips the backend status back
 *   - the toolbar search feeds the server-side `q` filter
 *
 * Provisioning goes through the admin API; the SPA is served from the same
 * server root.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  app,
  ADMIN_JWT,
  primeSession,
  makeApiRequest,
  uniq,
} from "./test-helpers";
const adminRequest = makeApiRequest(() => baseUrl);
import { waitForTextInUI } from "./ui-helpers";

let baseUrl = "";
let view: Bun.WebView;
let appRecord: { id: string; publicKey: string };
let issuesUrl = "";
const message = `ui problem ${uniq()}`;
const PROJECT_NAME = `Issues UI Project ${uniq()}`;

async function issueStatus(): Promise<string | null> {
  const response = await adminRequest(
    "GET",
    `/api/apps/${appRecord.id}/issues`,
  );
  const body = (await response.json()) as { data?: Array<{ status: string }> };
  return body.data?.[0]?.status ?? null;
}

async function waitForIssueStatus(
  expected: string,
  timeoutMs = 15000,
): Promise<void> {
  const start = Date.now();
  let last: string | null = null;
  while (Date.now() - start < timeoutMs) {
    last = await issueStatus();
    if (last === expected) return;
    await Bun.sleep(100);
  }
  throw new Error(`issue status stayed "${last}", expected "${expected}"`);
}

/** Waits for a list row containing `rowText` to appear/disappear. */
async function waitForRow(
  rowText: string,
  present: boolean,
  timeoutMs = 15000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found =
      (await view.evaluate(`(() => {
        const rows = Array.from(document.querySelectorAll("button"))
          .filter((el) => (el.className || "").includes("w-full"));
        return rows.some((el) => (el.textContent || "").includes(${JSON.stringify(rowText)}));
      })()`)) ?? false;
    if (found === present) return;
    await Bun.sleep(400);
  }
  throw new Error(
    `row "${rowText}" ${present ? "never appeared" : "never disappeared"}`,
  );
}

/** Opens the row containing `rowText` and clicks its action by label. */
async function clickRowAction(
  rowText: string,
  actionLabel: string,
): Promise<boolean> {
  const opened =
    (await view.evaluate(`(() => {
      const row = Array.from(document.querySelectorAll("button"))
        .filter((el) => (el.className || "").includes("w-full"))
        .find((el) => (el.textContent || "").includes(${JSON.stringify(rowText)}));
      if (!row) return false;
      row.click();
      return true;
    })()`)) ?? false;
  if (!opened) return false;
  await Bun.sleep(400);
  return (
    (await view.evaluate(`(() => {
      const button = Array.from(document.querySelectorAll("button"))
        .find((el) => (el.textContent || "").trim() === ${JSON.stringify(actionLabel)});
      if (!button) return false;
      button.click();
      return true;
    })()`)) ?? false
  );
}

/** Clicks the status filter button (its label starts with the status). */
async function clickChip(label: string): Promise<boolean> {
  return (
    (await view.evaluate(`(() => {
      const chip = Array.from(document.querySelectorAll("button"))
        .find((el) => (el.textContent || "").trim().toLowerCase().startsWith(${JSON.stringify(label.toLowerCase())}));
      if (!chip) return false;
      chip.click();
      return true;
    })()`)) ?? false
  );
}

/** The Issues page is route-scoped: (re)open the app's URL. */
async function openIssues(): Promise<void> {
  await view.navigate(issuesUrl);
  await waitForTextInUI(view, "Issues", 20000);
}

/** The selected status filter chip's text (the selected chip is raised). */
async function activeChip(): Promise<string> {
  return String(
    (await view.evaluate(`Array.from(document.querySelectorAll("button"))
      .find((el) => el.className.includes("shadow-sm")
        && /^(unresolved|resolved|ignored)/i.test((el.textContent || "").trim()))
      ?.textContent ?? ""`)) ?? "",
  )
    .trim()
    .toLowerCase();
}

describe("Issues page — resolve/reopen in the real UI", () => {
  beforeAll(async () => {
    app.listen(0);
    const server = (app as any).server;
    baseUrl = `http://localhost:${server.port}`;

    const project = (await (
      await adminRequest("POST", "/api/projects", { name: PROJECT_NAME })
    ).json()) as { id: string };
    appRecord = (await (
      await adminRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "Issues UI App",
        platform: "frontend",
      })
    ).json()) as { id: string; publicKey: string };

    const ingested = await fetch(
      `${baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(appRecord.publicKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_id: crypto.randomUUID(),
          level: "error",
          message,
          environment: "test",
        }),
      },
    );
    expect(ingested.ok).toBe(true);
    await waitForIssueStatus("unresolved");

    issuesUrl = `${baseUrl}/projects/${project.id}/apps/${appRecord.id}`;
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, baseUrl, ADMIN_JWT);
    await view.navigate(issuesUrl);
    await waitForTextInUI(view, "Issues", 20000);
  });

  afterAll(async () => {
    await view?.close();
    (app as any).server?.stop(true);
  });

  it("lists the ingested error under the unresolved filter", async () => {
    await openIssues();
    await waitForRow(message, true);
    expect(await activeChip()).toStartWith("unresolved");
  }, 30000);

  it("resolves the issue and reopens it from the resolved filter", async () => {
    await openIssues();
    await waitForRow(message, true);

    expect(await clickRowAction(message, "Resolve")).toBe(true);
    await waitForRow(message, false);
    await waitForIssueStatus("resolved");

    // The resolved filter lists it with a Reopen action.
    expect(await clickChip("resolved")).toBe(true);
    await waitForRow(message, true);
    expect(await activeChip()).toStartWith("resolved");

    expect(await clickRowAction(message, "Reopen")).toBe(true);
    await waitForRow(message, false);
    await waitForIssueStatus("unresolved");

    // …and it is back in the default unresolved filter.
    expect(await clickChip("unresolved")).toBe(true);
    await waitForRow(message, true);
  }, 30000);

  it("searches the list through the server-side q filter", async () => {
    await openIssues();
    await waitForRow(message, true);

    const typed = await view.evaluate(`(() => {
      const el = document.querySelector('input[aria-label="Search issues"]');
      if (!el) return false;
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      ).set;
      setter.call(el, "no-such-issue-xyz");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);
    expect(typed).toBe(true);

    await waitForTextInUI(view, "No unresolved issues");
    await waitForRow(message, false);
  }, 30000);
});
