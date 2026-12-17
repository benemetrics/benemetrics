/**
 * E2E Test: the project detail screen in the real UI.
 *
 * The page shows the project's stats and alert channels, creates apps,
 * duplicates the project (apps included) and guards deletion behind a
 * confirmation.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  makeApiRequest,
  primeSession,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";
import {
  clickSelector,
  clickText,
  fillPlaceholder,
  waitForTextGone,
  waitForTextInUI,
} from "./ui-helpers";

const PROJECT_NAME = `Project UI ${Date.now()}`;
const APP_NAME = `Project App ${Date.now()}`;
const CHANNEL_NAME = `Project webhook ${Date.now()}`;

let testServer: TestServer;
let view: Bun.WebView;
let projectId = "";
const admin = makeApiRequest(() => testServer.baseUrl);

async function appNames(id: string): Promise<string[]> {
  const apps = (await (
    await admin("GET", `/api/projects/${id}/apps`)
  ).json()) as Array<{
    name: string;
  }>;
  return apps.map((app) => app.name).sort();
}

async function openProject(): Promise<void> {
  await view.navigate(`${testServer.baseUrl}/projects/${projectId}`);
  await waitForTextInUI(view, PROJECT_NAME);
}

describe("Project detail UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    projectId = (
      (await (
        await admin("POST", "/api/projects", { name: PROJECT_NAME })
      ).json()) as {
        id: string;
      }
    ).id;
    const connection = (await (
      await admin("POST", "/api/settings/alert-connections", {
        name: CHANNEL_NAME,
        type: "webhook",
        secrets: { url: "http://localhost:9999/hook" },
      })
    ).json()) as { id: string };
    const channel = await admin("POST", `/api/projects/${projectId}/channels`, {
      name: CHANNEL_NAME,
      connectionId: connection.id,
    });
    expect(channel.status).toBe(200);

    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("shows the project stats and its alert channel", async () => {
    await openProject();
    const body = (await waitForTextInUI(view, CHANNEL_NAME)).toLowerCase();
    expect(body).toContain("open issues");
    expect(body).toContain("events 24h");
    // Deliverability is a status pill; the send-test action is an icon
    // button labelled for assistive tech.
    expect(body).toContain("verified");
    expect(
      await view.evaluate(
        `!!document.querySelector('button[aria-label="Send test to ${CHANNEL_NAME}"]')`,
      ),
    ).toBe(true);
  }, 30000);

  it("creates an app from the project page", async () => {
    await openProject();
    expect(await clickText(view, "New app")).toBe(true);
    expect(await fillPlaceholder(view, "Android Shop", APP_NAME)).toBe(true);
    expect(await clickText(view, "Create app")).toBe(true);
    await waitFor(
      () => appNames(projectId),
      (names) => names.includes(APP_NAME),
    );

    await openProject();
    await waitForTextInUI(view, APP_NAME);
  }, 40000);

  it("duplicates the project with its apps", async () => {
    await openProject();
    expect(await clickSelector(view, '[aria-label="Duplicate project"]')).toBe(
      true,
    );
    await waitForTextInUI(view, `${PROJECT_NAME} (copy)`);

    const projects = (await (
      await admin("GET", "/api/projects")
    ).json()) as Array<{
      id: string;
      name: string;
    }>;
    const copy = projects.find(
      (project) => project.name === `${PROJECT_NAME} (copy)`,
    );
    expect(copy).toBeDefined();
    expect(await appNames(copy!.id)).toEqual(await appNames(projectId));
  }, 30000);

  it("keeps the project when the delete confirmation is cancelled", async () => {
    await openProject();
    expect(await clickSelector(view, '[aria-label="Delete project"]')).toBe(
      true,
    );
    await waitForTextInUI(view, `Delete ${PROJECT_NAME}?`);
    expect(await clickText(view, "Cancel")).toBe(true);
    expect(await waitForTextGone(view, `Delete ${PROJECT_NAME}?`)).toBe(true);
    expect((await admin("GET", `/api/projects/${projectId}`)).status).toBe(200);
  }, 30000);
});
