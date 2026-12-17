/**
 * E2E Test: the alerts screen's rule actions in the real UI.
 *
 * Creates a rule (with an existing channel), toggles it and deletes it
 * through the route-scoped screen.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  primeSession,
  startTestServer,
  type TestServer,
  makeApiRequest,
} from "./test-helpers";
import {
  clickSelector,
  clickText,
  setControlValue,
  waitForTextGone,
  waitForTextInUI,
} from "./ui-helpers";
const admin = makeApiRequest(() => testServer.baseUrl);

const CHANNEL_NAME = `alerts-ui-channel-${Date.now()}`;
const RULE_NAME = `alerts-ui-rule-${Date.now()}`;

let testServer: TestServer;
let view: Bun.WebView;
let channelId = "";

async function rules(): Promise<
  Array<{ name: string; isEnabled: boolean; channelIds: string[] | null }>
> {
  return (await admin("GET", `/api/apps/${testServer.appId}/rules`)).json();
}

describe("Alerts UI actions", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
    const connection = (await (
      await admin("POST", "/api/settings/alert-connections", {
        name: CHANNEL_NAME,
        type: "webhook",
        secrets: { url: "http://localhost:9999/hook" },
      })
    ).json()) as { id: string };
    const channel = await admin(
      "POST",
      `/api/projects/${testServer.projectId}/channels`,
      {
        name: CHANNEL_NAME,
        connectionId: connection.id,
      },
    );
    expect(channel.status).toBe(200);
    channelId = ((await channel.json()) as { id: string }).id;

    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
    await view.navigate(
      `${testServer.baseUrl}/projects/${testServer.projectId}/apps/${testServer.appId}/alerts`,
    );
    await waitForTextInUI(view, "New rule");
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("creates a rule with a channel", async () => {
    expect(await clickText(view, "New rule")).toBe(true);
    expect(
      await setControlValue(view, 'input[aria-label="Rule name"]', RULE_NAME),
    ).toBe(true);
    // Channels are checkbox labels in the rule form.
    expect(
      await view.evaluate(`(() => {
        const label = Array.from(document.querySelectorAll("label"))
          .find((el) => (el.textContent || "").includes(${JSON.stringify(CHANNEL_NAME)}));
        const input = label?.querySelector("input[type=checkbox]");
        if (!input) return false;
        input.click();
        return true;
      })()`),
    ).toBe(true);
    expect(await clickText(view, "Save rule")).toBe(true);

    await waitForTextInUI(view, RULE_NAME);
    const rule = (await rules()).find((entry) => entry.name === RULE_NAME);
    expect(rule?.channelIds).toEqual([channelId]);
  }, 40000);

  it("pauses and deletes the rule", async () => {
    const label = `Toggle ${RULE_NAME}`;
    expect(await clickSelector(view, `button[aria-label="${label}"]`)).toBe(
      true,
    );

    const deadline = Date.now() + 15000;
    let paused = false;
    while (Date.now() < deadline) {
      paused =
        (await view.evaluate(
          `document.querySelector('button[aria-label="${label}"]')?.getAttribute("aria-checked") === "false"`,
        )) ?? false;
      if (paused) break;
      await Bun.sleep(300);
    }
    expect(paused).toBe(true);
    expect(
      (await rules()).find((entry) => entry.name === RULE_NAME)?.isEnabled,
    ).toBe(false);

    expect(await clickSelector(view, 'button[title="Delete rule"]')).toBe(true);
    expect(await clickText(view, "Delete rule")).toBe(true);
    expect(await waitForTextGone(view, RULE_NAME)).toBe(true);
    expect((await rules()).some((entry) => entry.name === RULE_NAME)).toBe(
      false,
    );
  }, 40000);
});
