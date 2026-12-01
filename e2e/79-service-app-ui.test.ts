/**
 * E2E Test: service app end-to-end in the real UI.
 *
 * Creates the app through the frontend (service platform), reads the log
 * ingest URL off the app page, ingests log lines with it, and asserts the
 * data is visible in the frontend: every line as an event on the Events
 * page, error logs (not info ones) as issues with their level on the Issues
 * page, and the saved scrape target on the Metrics setup page.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  ADMIN_JWT,
  primeSession,
  startTestServer,
  waitFor,
  waitForEventListItem,
  type TestServer,
} from "./test-helpers";
import {
  bodyText,
  clickText,
  fillPlaceholder,
  setControlValue,
  waitForTextInUI,
} from "./ui-helpers";

let testServer: TestServer;
let view: Bun.WebView;
let projectId = "";
let appId = "";
let publicKey = "";
let appUrl = "";

const APP_NAME = `Service UI App ${Date.now()}`;
const INFO_MESSAGE = `service ui info ${Date.now()}`;
const ERROR_MESSAGE = `service ui payment failed ${Date.now()}`;

function postLogs(body: string): Promise<Response> {
  return fetch(`${testServer.baseUrl}/api/1/logs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-ndjson",
      "X-Glitchlog-Key": publicKey,
    },
    body,
  });
}

async function waitForIssue(title: string): Promise<void> {
  await waitFor(
    async () => {
      const response = await fetch(
        `${testServer.baseUrl}/api/apps/${appId}/issues?limit=100`,
        { headers: ADMIN_HEADERS },
      );
      return (await response.json()) as { data: Array<{ title: string }> };
    },
    (body) => body.data.some((issue) => issue.title.includes(title)),
    20000,
  );
}

describe("Service app UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    const project = (await (
      await fetch(`${testServer.baseUrl}/api/projects`, {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({ name: `Service UI Project ${Date.now()}` }),
      })
    ).json()) as { id: string };
    projectId = project.id;

    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
    await view.navigate(`${testServer.baseUrl}/projects/${projectId}`);
    await waitForTextInUI(view, "Apps", 60000);

    // Create the app through the frontend and pick the service platform.
    expect(await clickText(view, "New app")).toBe(true);
    expect(await fillPlaceholder(view, "Android Shop", APP_NAME)).toBe(true);
    expect(await clickText(view, "Service")).toBe(true);
    expect(await clickText(view, "Create app")).toBe(true);
    // The form itself mentions the log ingest URL once service is picked,
    // so wait for the navigation to the new app page first.
    const navigated = await waitFor(
      async () => (await view.evaluate("window.location.href")) as string,
      (href) => href.includes("/apps/"),
      20000,
    );
    await waitForTextInUI(view, "Log ingest URL");

    const ingestUrl = (await view.evaluate(`(() => {
      const button = Array.from(document.querySelectorAll("button"))
        .find((el) => (el.innerText || "").includes("Log ingest URL"));
      const match = (button?.innerText || "").match(/https?:\\/\\/\\S+/);
      return match ? match[0] : "";
    })()`)) as string;
    expect(ingestUrl).toContain("@");
    const dsn = new URL(ingestUrl);
    publicKey = decodeURIComponent(dsn.username);
    appUrl = navigated;
    appId = new URL(appUrl).pathname.split("/").pop()!;

    // Logs need a saved setup: save the suggested mappings from the Log
    // setup page, which fit these fields.
    await view.navigate(`${appUrl}/log-setup`);
    await waitForTextInUI(view, "Example log");
    expect(await clickText(view, "Save")).toBe(true);
    await waitForTextInUI(view, "Log mapping saved");

    // Ingest through the URL shown in the UI. One batch: each line is
    // stored as its own event.
    const infoLine = JSON.stringify({
      ts: "2026-10-28T23:01:02Z",
      severity: "info",
      body: INFO_MESSAGE,
    });
    const errorLine = JSON.stringify({
      ts: "2026-10-28T23:02:14Z",
      severity: "ERROR",
      body: ERROR_MESSAGE,
    });
    expect((await postLogs(`${infoLine}\n${errorLine}\n`)).status).toBe(200);

    // Make sure both rows are stored before opening the screens.
    for (const message of [INFO_MESSAGE, ERROR_MESSAGE]) {
      await waitForEventListItem(
        testServer.baseUrl,
        (entry) =>
          (entry as { event?: { message?: string } }).event?.message ===
          message,
        20000,
        appId,
      );
    }
    await waitForIssue(ERROR_MESSAGE);
  }, 120000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("shows the service-only setup tabs and hides Releases", async () => {
    await view.navigate(appUrl);
    const body = await waitForTextInUI(view, "Log ingest URL");
    expect(body).toContain("Log setup");
    expect(body).toContain("Metrics setup");
    expect(body).not.toContain("Releases");
  }, 30000);

  it("lists the ingested logs as events in the UI", async () => {
    await view.navigate(`${appUrl}/events`);
    await waitForTextInUI(view, ERROR_MESSAGE);
    const body = await bodyText(view);
    expect(body).toContain(INFO_MESSAGE);
    expect(body).toContain(ERROR_MESSAGE);
  }, 30000);

  it("shows error logs as issues with their level, not info logs", async () => {
    await view.navigate(appUrl);
    const body = await waitForTextInUI(view, ERROR_MESSAGE);
    expect(body).toContain(`ERROR\nError\n${ERROR_MESSAGE}`);
    expect(body).not.toContain(INFO_MESSAGE);
  }, 30000);

  it("saves the metrics target from the UI and keeps it", async () => {
    await view.navigate(`${appUrl}/metrics-setup`);
    await waitForTextInUI(view, "Scrape target");
    expect(
      await fillPlaceholder(
        view,
        "http://host:9090/metrics",
        "http://localhost:9/metrics",
      ),
    ).toBe(true);
    expect(
      await setControlValue(
        view,
        'input[aria-label="Scrape frequency in seconds"]',
        "60",
      ),
    ).toBe(true);
    expect(
      await setControlValue(
        view,
        'textarea[aria-label="Metric name prefixes"]',
        "checkout_",
      ),
    ).toBe(true);
    expect(await clickText(view, "Save")).toBe(true);
    await waitForTextInUI(view, "Scrape target saved");

    // Reload: the saved target is visible again.
    await view.navigate(`${appUrl}/metrics-setup`);
    await waitForTextInUI(view, "Scrape target");
    const saved = await view.evaluate(`(() => ({
      url: document.querySelector('input[aria-label="Scrape URL"]')?.value ?? "",
      frequency: document.querySelector('input[aria-label="Scrape frequency in seconds"]')?.value ?? "",
    }))()`);
    expect(saved).toEqual({
      url: "http://localhost:9/metrics",
      frequency: "60",
    });
  }, 60000);
});
