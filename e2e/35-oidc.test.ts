/**
 * E2E: OIDC authentication end to end.
 *
 * The suite's identity provider stub (`e2e/oidc-provider.ts`) serves the
 * discovery document and the JWKS; the backend discovers it at boot and
 * verifies the provider's JWTs with the published key.
 *
 * A verified identity is an id (`<issuer>-<subject>`) — there is no user
 * profile — and a provider JWT only authenticates when one of its groups
 * has an enabled permission rule. The tests grant the identity one project
 * with the admin JWT.
 */
import {
  afterAll, beforeAll, describe, expect,
  it,
} from "bun:test";
import * as jose from "jose";
import { app, ADMIN_HEADERS } from "./test-helpers";
import { db } from "db";
import { permissionRules } from "db/schema/permissions";
import { identityId, oidcProvider, type SignOptions } from "./oidc-provider";

const SUBJECT = "e2e-oidc-user";
// The group the test identity authenticates with. It needs a permission
// rule so the allowed-groups gate admits tokens carrying it; the grant
// itself is read-nothing, so the identity stays out of scope.
const GROUP = "e2e-oidc";

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
let appId = "";
let projectId = "";

beforeAll(async () => {
  app.listen(0);
  server = (app as unknown as { server: ReturnType<typeof Bun.serve> }).server;
  baseUrl = `http://localhost:${server.port}`;

  // The group rule the gate checks. Seeded directly: the rules endpoint
  // does not accept a group.
  await db
    .insert(permissionRules)
    .values({ name: GROUP, group: GROUP, isEnabled: true, canWrite: false })
    .onConflictDoNothing();

  const project = (await (
    await fetch(`${baseUrl}/api/projects`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: `OIDC ${Date.now()}` }),
    })
  ).json()) as { id: string };
  const createdApp = (await (
    await fetch(`${baseUrl}/api/projects/${project.id}/apps`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: "OIDC App", platform: "frontend" }),
    })
  ).json()) as { id: string };
  appId = createdApp.id;
  projectId = project.id;

  // The grant for the provider identity.
  const created = await fetch(`${baseUrl}/api/permissions/grants`, {
    method: "POST",
    headers: ADMIN_HEADERS,
    body: JSON.stringify({
      identityId: identityId(SUBJECT),
      label: "e2e oidc identity",
      projectIds: [project.id],
      isEnabled: true,
    }),
  });
  expect(created.status).toBe(200);
});

afterAll(() => {
  server?.stop(true);
});

async function sign(options: SignOptions = {}): Promise<string> {
  return oidcProvider.sign({
    ...options,
    claims: { groups: [GROUP], ...options.claims },
  });
}

async function adminStatus(token: string): Promise<number> {
  const response = await fetch(`${baseUrl}/api/projects`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return response.status;
}

describe("OIDC authentication", () => {
  it("accepts a provider JWT and scopes the projects to its grant", async () => {
    const token = await sign({ claims: { sub: SUBJECT } });
    const response = await fetch(`${baseUrl}/api/projects`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as Array<{ id: string }>;
    expect(body.map((project) => project.id)).toEqual([projectId]);
  });

  it("accepts a provider JWT on the UI surface", async () => {
    const token = await sign({ claims: { sub: SUBJECT } });
    const response = await fetch(`${baseUrl}/api/apps/${appId}/events`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(response.status).toBe(200);
  });

  it("rejects a JWT for another audience", async () => {
    const token = await sign({
      audience: "someone-else",
      claims: { sub: SUBJECT },
    });
    const response = await fetch(`${baseUrl}/api/projects`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(response.status).toBe(401);
  });

  it("rejects a JWT signed by an unknown key", async () => {
    const unknown = await jose.generateKeyPair("RS256", { extractable: true });
    const token = await new jose.SignJWT({ sub: SUBJECT })
      .setProtectedHeader({ alg: "RS256", kid: "e2e-unknown" })
      .setIssuer(oidcProvider.issuer)
      .setAudience(oidcProvider.clientId)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(unknown.privateKey);
    const response = await fetch(`${baseUrl}/api/projects`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(response.status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const token = await sign({
      claims: { sub: SUBJECT },
      expiresIn: "-1m",
    });
    expect(await adminStatus(token)).toBe(401);
  });

  it("rejects a token from another issuer", async () => {
    const token = await sign({
      issuer: "https://other-issuer.example.com",
      claims: { sub: SUBJECT },
    });
    // The issuer is verified against the configured one.
    expect(await adminStatus(token)).toBe(401);
  });

  it("rejects an issuer that differs only by a trailing slash", async () => {
    const token = await sign({
      issuer: `${oidcProvider.issuer}/`,
      claims: { sub: SUBJECT },
    });
    // The trailing slash is part of the identity id.
    expect(await adminStatus(token)).toBe(401);
  });

  it("rejects a token signed with another algorithm than the published key", async () => {
    const pss = await jose.generateKeyPair("PS256", { extractable: true });
    const token = await new jose.SignJWT({ sub: SUBJECT })
      .setProtectedHeader({ alg: "PS256", kid: "e2e-key" })
      .setIssuer(oidcProvider.issuer)
      .setAudience(oidcProvider.clientId)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(pss.privateKey);
    expect(await adminStatus(token)).toBe(401);
  });

  it("answers an unknown app id and an out-of-scope app id alike", async () => {
    const token = await sign({ claims: { sub: SUBJECT } });

    // An app that exists — the identity's grant is read-nothing, so the
    // app is out of its scope.
    const project = await fetch(`${baseUrl}/api/projects`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: `OIDC probe ${Date.now()}` }),
    });
    const projectId = ((await project.json()) as { id: string }).id;
    const created = await fetch(`${baseUrl}/api/projects/${projectId}/apps`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: "hidden-api", platform: "frontend" }),
    });
    const appId = ((await created.json()) as { id: string }).id;

    const unknown = await fetch(
      `${baseUrl}/api/apps/${crypto.randomUUID()}/issues`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const hidden = await fetch(`${baseUrl}/api/apps/${appId}/issues`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    // Both an unknown app and an out-of-scope app are 404s.
    expect(unknown.status).toBe(404);
    expect(hidden.status).toBe(404);
  });

  it("rejects a token whose authorized party is another client", async () => {
    const token = await sign({
      claims: { sub: SUBJECT, azp: "other-client" },
      audience: [oidcProvider.clientId, "other-client"],
    });
    expect(await adminStatus(token)).toBe(401);
  });

  it("shows nothing to a token with neither a granted identity nor a ruled group", async () => {
    const token = await sign({
      claims: { sub: "e2e-oidc-stranger", groups: ["e2e-no-such-group"] },
    });
    const response = await fetch(`${baseUrl}/api/projects`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  it("rejects a token without an expiry", async () => {
    const token = await sign({ claims: { sub: SUBJECT }, expiresIn: null });
    expect(await adminStatus(token)).toBe(401);
  });
});
