/**
 * E2E Test: the Permissions screen in the real UI.
 *
 * The screen administers the read scope: the group rules, the identity
 * grants and the change trail. It requires an admin OIDC identity.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  ADMIN_JWT,
  primeSession,
  startTestServer,
  type TestServer,
} from "./test-helpers";
import {
  clickText,
  fillPlaceholder,
  waitForTextGone,
  waitForTextInUI,
} from "./ui-helpers";

let testServer: TestServer;
let view: Bun.WebView;
const GROUP_NAME = `ui-group-${Date.now()}`;

async function ruleGroups(): Promise<string[]> {
  const response = await fetch(`${testServer.baseUrl}/api/permissions/rules`, {
    headers: ADMIN_HEADERS,
  });
  return ((await response.json()) as Array<{ group: string | null }>).map(
    (rule) => rule.group ?? "",
  );
}

describe("Permissions UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
    await view.navigate(`${testServer.baseUrl}/settings`);
    await waitForTextInUI(view, "Permissions");
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("creates a group rule, lists it and deletes it", async () => {
    // The "New group" form is always visible; both the display name and the
    // OIDC group claim are required.
    expect(await fillPlaceholder(view, "e.g. Mobile team", GROUP_NAME)).toBe(
      true,
    );
    expect(
      await fillPlaceholder(view, "e.g. acme-eng-mobile", GROUP_NAME),
    ).toBe(true);
    expect(await clickText(view, "Create group")).toBe(true);
    await waitForTextInUI(view, GROUP_NAME);
    expect(await ruleGroups()).toContain(GROUP_NAME);

    // The delete action lives in the rule's row and opens a confirmation.
    const removed = await view.evaluate(`(() => {
      // Ancestors come first in document order: the last match is the row.
      const row = Array.from(document.querySelectorAll("div"))
        .filter((el) => (el.innerText || "").includes(${JSON.stringify(GROUP_NAME)})
          && el.querySelector('button[title="Delete group"]'))
        .at(-1);
      row?.querySelector('button[title="Delete group"]').click();
      return !!row;
    })()`);
    expect(removed).toBe(true);
    expect(await clickText(view, "Delete group")).toBe(true);
    expect(await waitForTextGone(view, GROUP_NAME)).toBe(true);
    expect(await ruleGroups()).not.toContain(GROUP_NAME);
  }, 60000);
});
