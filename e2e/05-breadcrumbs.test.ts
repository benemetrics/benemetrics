/**
 * E2E Test: Breadcrumbs
 *
 * The breadcrumbs the SDK records before an error are stored with it, in
 * order and with their data.
 */

import * as Sentry from "@sentry/bun";
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
  type TestServer,
  initSentryForTest,
  makeEventWaiters,
} from "./test-helpers";
let testServer: TestServer;
const { waitForEvent } = makeEventWaiters<any>(
  () => testServer.baseUrl,
  () => testServer.appId,
);

beforeAll(async () => {
  testServer = await startTestServer();
  initSentryForTest({ dsn: testServer.dsn });
});

afterAll(() => {
  testServer?.stop();
});

describe("Breadcrumbs", () => {
  it("stores the breadcrumbs recorded before an error", async () => {
    const eventId = Sentry.withScope((scope) => {
      scope.clearBreadcrumbs();
      scope.addBreadcrumb({
        category: "navigation",
        data: { from: "/cart", to: "/checkout" },
      });
      scope.addBreadcrumb({
        type: "http",
        category: "fetch",
        data: { url: "/api/orders", method: "POST", status_code: 500 },
        timestamp: 1700000000,
      });
      scope.addBreadcrumb({
        category: "user.action",
        message: "User clicked submit button",
        level: "info",
      });
      return Sentry.captureException(new Error("Checkout failed"));
    });
    await Sentry.flush(5000);

    const event = await waitForEvent(eventId);
    expect(
      event.breadcrumbs.map((crumb: { category: string }) => crumb.category),
    ).toEqual(["navigation", "fetch", "user.action"]);
    expect(event.breadcrumbs[1]).toMatchObject({
      type: "http",
      data: { url: "/api/orders", method: "POST", status_code: 500 },
      timestamp: 1700000000,
    });
    expect(event.breadcrumbs[2].message).toBe("User clicked submit button");
  });
});
