/**
 * E2E: admin auth enforcement boundaries.
 *
 * /api/* requires the OIDC admin credential: unauthenticated or invalid
 * mutations fail with 401 and leave no side effect, and an authenticated
 * identity without the admin group is refused the admin-only surfaces.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { connect } from "node:net";
import { db } from "db";
import { permissionRules } from "db/schema/permissions";
import {
  ADMIN_HEADERS,
  startTestServer,
  type TestServer,
} from "./test-helpers";
import { identityId, oidcProvider } from "./oidc-provider";
let testServer: TestServer;
let memberHeaders: Record<string, string>;

async function projectNames(): Promise<string[]> {
  const response = await fetch(`${testServer.baseUrl}/api/projects`, {
    headers: ADMIN_HEADERS,
  });
  return ((await response.json()) as Array<{ name: string }>).map(
    (project) => project.name,
  );
}

beforeAll(async () => {
  testServer = await startTestServer();
  // An authenticated, non-admin identity: its group is allowed in and it
  // may write to the test project, but it is not in the `admin` group.
  await db
    .insert(permissionRules)
    .values({
      name: "e2e-member",
      group: "e2e-member",
      isEnabled: true,
      canWrite: false,
    })
    .onConflictDoNothing();
  const grant = await fetch(`${testServer.baseUrl}/api/permissions/grants`, {
    method: "POST",
    headers: ADMIN_HEADERS,
    body: JSON.stringify({
      identityId: identityId("e2e-member"),
      label: "e2e member",
      projectIds: [testServer.projectId],
      canWrite: true,
      isEnabled: true,
    }),
  });
  expect(grant.status).toBe(200);
  memberHeaders = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${await oidcProvider.sign({
      claims: { sub: "e2e-member", groups: ["e2e-member"] },
    })}`,
  };
});

afterAll(() => {
  testServer?.stop();
});

describe("Admin guard enforcement", () => {
  it("rejects a mutation without a token and creates nothing", async () => {
    const response = await fetch(`${testServer.baseUrl}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Unauth" }),
    });
    expect(response.status).toBe(401);
    expect(await projectNames()).not.toContain("Unauth");
  });

  it("rejects an invalid token and creates nothing", async () => {
    const response = await fetch(`${testServer.baseUrl}/api/projects`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer wrong-token",
      },
      body: JSON.stringify({ name: "WrongToken" }),
    });
    expect(response.status).toBe(401);
    expect(await projectNames()).not.toContain("WrongToken");
  });

  it("answers a non-ASCII credential with 401, not 500", async () => {
    // A raw socket is the only way to send a lone latin-1 byte in a header.
    const request = Buffer.concat([
      Buffer.from(
        "GET /api/projects HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ",
        "latin1",
      ),
      Buffer.from([0xe9]),
      Buffer.from("token\r\nConnection: close\r\n\r\n", "latin1"),
    ]);
    const raw = await new Promise<string>((resolve, reject) => {
      const socket = connect(
        Number(new URL(testServer.baseUrl).port),
        "127.0.0.1",
        () => socket.write(request),
      );
      let data = "";
      socket.on("data", (chunk) => {
        data += chunk.toString("latin1");
      });
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
    });
    expect(raw.split("\r\n")[0]).toBe("HTTP/1.1 401 Unauthorized");
  });

  it("accepts the admin token on the admin API and the UI surface", async () => {
    const created = await fetch(`${testServer.baseUrl}/api/projects`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: `Guarded-${Date.now()}` }),
    });
    expect(created.status).toBe(200);
    const events = await fetch(
      `${testServer.baseUrl}/api/apps/${testServer.appId}/events`,
      { headers: ADMIN_HEADERS },
    );
    expect(events.status).toBe(200);
  });

  it("rejects the UI surface without credentials", async () => {
    const events = await fetch(
      `${testServer.baseUrl}/api/apps/${testServer.appId}/events`,
    );
    expect(events.status).toBe(401);
  });

  it("refuses admin-only routes to an authenticated non-admin identity", async () => {
    for (const [method, path, body] of [
      ["POST", "/api/projects", { name: "Member project" }],
      ["DELETE", `/api/projects/${testServer.projectId}`, undefined],
      ["GET", "/api/permissions/rules", undefined],
      ["GET", "/api/settings/events-ttl", undefined],
      ["GET", "/api/notifications/dlq", undefined],
      ["PUT", `/api/apps/${testServer.appId}/repository`, { repoUrl: null, repoBranch: null }],
      ["GET", `/api/apps/${testServer.appId}/source-map-token`, undefined],
    ] as const) {
      const response = await fetch(`${testServer.baseUrl}${path}`, {
        method,
        headers: memberHeaders,
        body: body ? JSON.stringify(body) : undefined,
      });
      expect(`${method} ${path} ${response.status}`).toBe(
        `${method} ${path} 403`,
      );
    }
    expect(await projectNames()).not.toContain("Member project");
    const project = await fetch(
      `${testServer.baseUrl}/api/projects/${testServer.projectId}`,
      { headers: ADMIN_HEADERS },
    );
    expect(project.status).toBe(200);
  });
});
