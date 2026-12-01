/**
 * E2E Test: the feature-flags screen in the real UI.
 *
 * Creates a draft flag, activates it and creates a user group from the
 * page; each step is verified through the admin API.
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
  clickText,
  fillPlaceholder,
  setControlValue,
  waitForTextInUI,
} from "./ui-helpers";

const FLAG_KEY = `flags-ui-${Date.now()}`;
const GROUP_NAME = `ui-group-${Date.now()}`;

let testServer: TestServer;
let view: Bun.WebView;
const admin = makeApiRequest(() => testServer.baseUrl);

function flagStatus(): Promise<string | undefined> {
  return admin(
    "GET",
    `/api/feature-flags?projectId=${testServer.projectId}&limit=100`,
  )
    .then(
      (response) =>
        response.json() as Promise<Array<{ key: string; status: string }>>,
    )
    .then((flags) => flags.find((flag) => flag.key === FLAG_KEY)?.status);
}

describe("Feature flags UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
    await view.navigate(
      `${testServer.baseUrl}/projects/${testServer.projectId}/flags`,
    );
    await waitForTextInUI(view, "Feature flags");
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("creates a draft flag and activates it", async () => {
    expect(await clickText(view, "New flag")).toBe(true);
    expect(await fillPlaceholder(view, "new-checkout", FLAG_KEY)).toBe(true);
    expect(await clickText(view, "Create draft flag")).toBe(true);
    await waitForTextInUI(view, FLAG_KEY);
    expect(await waitFor(flagStatus, (status) => status !== undefined)).toBe(
      "draft",
    );

    // Activating renders the Who / What they get / Results steps.
    expect(
      await setControlValue(
        view,
        `select[aria-label="Status for ${FLAG_KEY}"]`,
        "active",
      ),
    ).toBe(true);
    await waitForTextInUI(view, "What they get");
    expect(await waitFor(flagStatus, (status) => status === "active")).toBe(
      "active",
    );
  }, 40000);

  it("creates a user group with its rule", async () => {
    expect(await clickText(view, "Manage groups")).toBe(true);
    await waitForTextInUI(view, "New user group");
    expect(await fillPlaceholder(view, "Beta testers", GROUP_NAME)).toBe(true);
    expect(
      await setControlValue(
        view,
        'input[aria-label="Attribute 1"]',
        "user.plan",
      ),
    ).toBe(true);
    expect(
      await setControlValue(
        view,
        'select[aria-label="Operator 1"]',
        "is one of",
      ),
    ).toBe(true);
    expect(
      await setControlValue(view, 'input[aria-label="Values 1"]', "enterprise"),
    ).toBe(true);
    expect(await clickText(view, "Create group")).toBe(true);
    await waitForTextInUI(view, GROUP_NAME);

    const group = await waitFor(
      async () =>
        (
          (await (
            await admin(
              "GET",
              `/api/feature-flags/segments?projectId=${testServer.projectId}`,
            )
          ).json()) as Array<{
            name: string;
            rules: Array<{ attribute: string; value: unknown }>;
          }>
        ).find((segment) => segment.name === GROUP_NAME),
      (segment) => segment !== undefined,
    );
    expect(group!.rules).toHaveLength(1);
    expect(group!.rules[0]!.attribute).toBe("user.plan");
    expect(JSON.stringify(group!.rules[0]!.value)).toContain("enterprise");
  }, 40000);
});
