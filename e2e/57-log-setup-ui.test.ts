import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_JWT,
  primeSession,
  startTestServer,
  waitFor,
  type TestServer,
} from "./test-helpers";
import { clickText, setControlValue, waitForTextInUI } from "./ui-helpers";

let testServer: TestServer;
let view: Bun.WebView;

async function previewRecord(): Promise<string> {
  return String(
    (await view.evaluate(
      `Array.from(document.querySelectorAll("details"))
        .find((el) => el.querySelector("summary")?.textContent?.includes("Preview record"))
        ?.querySelector("pre")?.textContent ?? ""`,
    )) ?? "",
  );
}

describe("Log setup UI", () => {
  beforeAll(async () => {
    testServer = await startTestServer("service");
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
    await view.navigate(
      `${testServer.baseUrl}/projects/${testServer.projectId}/apps/${testServer.appId}/log-setup`,
    );
    await waitForTextInUI(view, "Example log");
  }, 40000);

  afterAll(async () => {
    await view?.close();
    testServer?.stop();
  });

  it("maps the default JSON example into the preview record", async () => {
    const record = await waitFor(previewRecord, (text) => text.length > 0);
    expect(record).toContain("payment 4821 failed: card_declined");
  }, 30000);

  it("re-parses the example with the selected parser", async () => {
    expect(await clickText(view, "LOGFMT")).toBe(true);
    await waitFor(
      previewRecord,
      (text) => !text.includes("payment 4821 failed"),
    );

    expect(
      await setControlValue(
        view,
        'textarea[aria-label="Example log"]',
        'severity=warn body="logfmt payment 4821 failed"',
      ),
    ).toBe(true);
    const record = await waitFor(previewRecord, (text) =>
      text.includes("logfmt payment 4821 failed"),
    );
    expect(record).toContain('"level": "warning"');
  }, 30000);
});
