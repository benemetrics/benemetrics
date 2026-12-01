/**
 * API Test: Source Maps (sentry-cli compatible upload + symbolication)
 *
 * Upload tokens are scoped to one app; the chunked upload itself is
 * covered in 52.
 * Runs in-process through app.handle (no listener, no port).
 */

import { describe, it, expect, beforeAll } from "bun:test";
import {
  handleFetch as fetch,
  TEST_ORIGIN,
  makeApiRequest,
} from "./test-helpers";
const adminRequest = makeApiRequest(() => TEST_ORIGIN);
const baseUrl = TEST_ORIGIN;

describe("Source Maps (sentry-cli compatible upload + symbolication)", () => {
  let projectId = "";
  let appId = "";
  let uploadToken = "";

  beforeAll(async () => {
    // Project -> App
    const projectRes = await adminRequest("POST", "/api/projects", {
      name: "Source Map E2E",
    });
    expect(projectRes.status).toBe(200);
    const project = (await projectRes.json()) as any;
    projectId = project.id;

    const appRes = await adminRequest(
      "POST",
      `/api/projects/${projectId}/apps`,
      { name: "web", platform: "frontend" },
    );
    expect(appRes.status).toBe(200);
    const createdApp = (await appRes.json()) as any;
    appId = createdApp.id;

    // No token exists until the first rotate; the GET is 404 when missing.
    const provisioned = await adminRequest(
      "GET",
      `/api/apps/${appId}/source-map-token`,
    );
    expect(provisioned.status).toBe(404);

    const tokenRes = await adminRequest(
      "POST",
      `/api/apps/${appId}/source-map-token/rotate`,
    );
    expect(tokenRes.status).toBe(200);
    const token = (await tokenRes.json()) as any;
    uploadToken = token.token;
    expect(uploadToken).toMatch(/^smt_/);
  });

  it("returns the current token without leaking the raw token", async () => {
    const res = await adminRequest(
      "GET",
      `/api/apps/${appId}/source-map-token`,
    );
    expect(res.status).toBe(200);
    const token = (await res.json()) as any;
    expect(token.tokenPrefix).toBe(uploadToken.slice(0, 8));
    expect(token.token).toBeUndefined();
    expect(token.tokenHash).toBeUndefined();
    expect(token.createdBy).toBeUndefined();
    expect(token.lastUsedAt).toBeNull();
  });

  it("scopes the token to a known app", async () => {
    const missing = await adminRequest(
      "GET",
      `/api/apps/${crypto.randomUUID()}/source-map-token`,
    );
    expect(missing.status).toBe(404);
  });

  it("rotates the current token", async () => {
    const rotated = await adminRequest(
      "POST",
      `/api/apps/${appId}/source-map-token/rotate`,
    );
    expect(rotated.status).toBe(200);
    const rotatedBody = (await rotated.json()) as any;
    expect(rotatedBody.token).toMatch(/^smt_/);
    expect(rotatedBody.tokenPrefix).toBe(rotatedBody.token.slice(0, 8));

    const current = await adminRequest(
      "GET",
      `/api/apps/${appId}/source-map-token`,
    );
    expect(((await current.json()) as any).tokenPrefix).toBe(
      rotatedBody.tokenPrefix,
    );
  });

  it("records the token's last use", async () => {
    const tokenRes = await adminRequest(
      "POST",
      `/api/apps/${appId}/source-map-token/rotate`,
    );
    expect(tokenRes.status).toBe(200);
    const freshToken = ((await tokenRes.json()) as { token: string }).token;

    const optionsRes = await fetch(
      `${baseUrl}/api/0/organizations/o/chunk-upload/`,
      { headers: { Authorization: `Bearer ${freshToken}` } },
    );
    expect(optionsRes.status).toBe(200);

    const currentToken = await adminRequest(
      "GET",
      `/api/apps/${appId}/source-map-token`,
    );
    const { lastUsedAt } = (await currentToken.json()) as {
      lastUsedAt: string | null;
    };
    expect(lastUsedAt).toBeTypeOf("string");

    // A second use within the minute does not rewrite the timestamp.
    await fetch(`${baseUrl}/api/0/organizations/o/chunk-upload/`, {
      headers: { Authorization: `Bearer ${freshToken}` },
    });
    const again = await adminRequest(
      "GET",
      `/api/apps/${appId}/source-map-token`,
    );
    expect(((await again.json()) as { lastUsedAt: string }).lastUsedAt).toBe(
      lastUsedAt!,
    );
  });
});
