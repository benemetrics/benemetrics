/**
 * E2E Test: admin routing/auth edges.
 *
 * Unknown routes, unknown ids and unsupported methods answer 404 instead
 * of leaking an internal error. (Credential checks: 08 and 19.)
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  ADMIN_HEADERS,
  startTestServer,
  type TestServer,
} from "./test-helpers";
let testServer: TestServer;

describe("Admin edges", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("404s for an unknown admin route", async () => {
    const response = await fetch(
      `${testServer.baseUrl}/api/definitely-not-a-route`,
      { headers: ADMIN_HEADERS },
    );
    expect(response.status).toBe(404);
  }, 30000);

  it("404s for an unknown project", async () => {
    const response = await fetch(
      `${testServer.baseUrl}/api/projects/${crypto.randomUUID()}`,
      { headers: ADMIN_HEADERS },
    );
    expect(response.status).toBe(404);
  }, 30000);

  it("rejects an unsupported method on a known route", async () => {
    const response = await fetch(`${testServer.baseUrl}/api/projects`, {
      method: "PUT",
      headers: ADMIN_HEADERS,
    });
    expect(response.status).toBe(404);
  }, 30000);
});
