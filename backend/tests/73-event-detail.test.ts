import { describe, it, expect } from "bun:test";
import {
  ADMIN_HEADERS,
  handleFetch,
  startTestApp,
  TEST_ORIGIN,
  waitForEventPayload,
} from "./test-helpers";

describe("Event detail", () => {
  it("reads the app's own event when another app shares its id", async () => {
    const first = await startTestApp();
    const created = await handleFetch(
      `${TEST_ORIGIN}/api/projects/${first.projectId}/apps`,
      {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({ name: "Second", platform: "frontend" }),
      },
    );
    const second = (await created.json()) as { id: string; publicKey: string };
    const eventId = crypto.randomUUID().replaceAll("-", "");
    for (const [publicKey, message] of [
      [first.publicKey, "from first"],
      [second.publicKey, "from second"],
    ] as const) {
      const response = await handleFetch(`${TEST_ORIGIN}/api/1/store/`, {
        method: "POST",
        headers: { "X-Sentry-Auth": `Sentry sentry_key=${publicKey}` },
        body: JSON.stringify({ event_id: eventId, message }),
      });
      expect(response.status).toBe(200);
    }

    for (const [appId, message] of [
      [first.appId, "from first"],
      [second.id, "from second"],
    ] as const) {
      const detail = await waitForEventPayload(appId, eventId);
      expect(JSON.stringify(detail.message)).toContain(message);
    }
  });
});
