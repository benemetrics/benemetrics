/**
 * E2E (real UI): the app's Settings tab and the repository link it feeds.
 *
 * An admin opens Settings, saves the repository and creates the source map
 * token, then asks for a suggestion on an issue and finds the diff's file
 * linked to the saved repository at the failing release.
 */

import {
  afterAll, beforeAll, describe, expect,
  it,
} from "bun:test";
import {
  ADMIN_HEADERS, ADMIN_JWT, primeSession, startTestServer,
  type TestServer,
} from "./test-helpers";
import { clickText, fillPlaceholder, waitForTextInUI } from "./ui-helpers";
import {
  connectAi, RELEASE, REPO, seedIssueWithSource,
  startAiStub,
} from "./ai-fixture";

let server: TestServer;
let view: Bun.WebView;
let issueId: string;
const stub = startAiStub();

const appUrl = () => `${server.baseUrl}/projects/${server.projectId}/apps/${server.appId}`;
const inputValues = async () =>
  (await view.evaluate(
    `Array.from(document.querySelectorAll("input")).map((input) => input.value)`,
  )) as string[];

beforeAll(async () => {
  server = await startTestServer();
  expect((await connectAi(server, stub.url)).status).toBe(200);
  issueId = await seedIssueWithSource(server);
  view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
  await primeSession(view, server.baseUrl, ADMIN_JWT);
});

afterAll(async () => {
  await view?.close();
  stub.stop();
  server?.stop();
});

describe("Settings tab", () => {
  it("is a tab of the app for an admin, with the repository and the source map token", async () => {
    await view.navigate(appUrl());
    await waitForTextInUI(view, "Settings");
    await view.navigate(`${appUrl()}/settings`);
    await waitForTextInUI(view, "Repository URL");
    await waitForTextInUI(view, "Source map token");
    expect(await view.evaluate(`document.querySelector('a[href$="/settings"]') !== null`)).toBe(true);
  });

  it("saves the repository and shows it again after a reload", async () => {
    expect(await fillPlaceholder(view, "https://github.com/owner/repo", REPO)).toBe(true);
    expect(await fillPlaceholder(view, "main", "release/1.0")).toBe(true);
    expect(await clickText(view, "Save")).toBe(true);
    await waitForTextInUI(view, "Repository saved");
    const app = (await (await fetch(`${server.baseUrl}/api/apps/${server.appId}`, { headers: ADMIN_HEADERS })).json()) as {
      repoUrl: string;
      repoBranch: string;
    };
    expect(app).toMatchObject({ repoUrl: REPO, repoBranch: "release/1.0" });
    await view.navigate(`${appUrl()}/settings`);
    await waitForTextInUI(view, "Repository URL");
    expect(await inputValues()).toEqual(expect.arrayContaining([REPO, "release/1.0"]));
  });

  it("refuses a repository URL that is not https://host/owner/repo without calling the server", async () => {
    expect(await fillPlaceholder(view, "https://github.com/owner/repo", `${REPO}/tree/main`)).toBe(true);
    expect(await clickText(view, "Save")).toBe(true);
    await waitForTextInUI(view, "Check the repository URL");
    const app = (await (await fetch(`${server.baseUrl}/api/apps/${server.appId}`, { headers: ADMIN_HEADERS })).json()) as {
      repoUrl: string;
    };
    expect(app.repoUrl).toBe(REPO);
  });

  it("creates the source map token and shows its value once", async () => {
    await view.navigate(`${appUrl()}/settings`);
    await waitForTextInUI(view, "Source map token");
    const body = await waitForTextInUI(view, "last used");
    expect(body).toContain("smt_");
    await view.evaluate(`document.querySelector('[aria-label="Rotate source map token"]').click()`);
    expect(await clickText(view, "Rotate token")).toBe(true);
    await waitForTextInUI(view, "shown only once");
  });
});

describe("the suggestion card", () => {
  it("links the diff's file to the saved repository at the failing release", async () => {
    await view.navigate(`${appUrl()}/issues/${issueId}`);
    await waitForTextInUI(view, "AI fix suggestion");
    expect(await clickText(view, "Suggest a fix")).toBe(true);
    await waitForTextInUI(view, "View on GitHub", 30000);
    const href = await view.evaluate(
      `document.querySelector('a[aria-label="View src/cart.ts on GitHub"]')?.getAttribute("href")`,
    );
    expect(href).toStartWith(`${REPO}/blob/${RELEASE}/src/cart.ts#L`);
    expect(await view.evaluate(`document.querySelectorAll("[data-diff=add]").length`)).toBe(1);
  });
});
