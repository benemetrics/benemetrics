/**
 * Core routes.
 *
 * These are not domain endpoints, but they are the first things a client
 * touches, so they get their own coverage:
 *   - GET / serves the SPA
 *   - SPA deep links fall back to the same document
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { app } from "./test-helpers";
let baseUrl = "";

beforeAll(() => {
  app.listen(0);
  baseUrl = `http://localhost:${(app as any).server.port}`;
});

afterAll(() => {
  app.stop();
});

describe("Core routes", () => {
  it("serves the SPA at the root", async () => {
    const response = await fetch(`${baseUrl}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("serves the SPA for deep links", async () => {
    const response = await fetch(`${baseUrl}/projects/example/apps/example`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
  });
});
