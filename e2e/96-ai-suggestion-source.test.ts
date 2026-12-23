/**
 * E2E: an AI fix suggestion built from the app's own source.
 *
 * The real pipeline, with only the model stubbed: sentry-cli uploads a
 * source map with sourcesContent, an event for that release is ingested and
 * symbolicated, the suggestion job reads the stored source from the object
 * store, sends it to an OpenAI-compatible endpoint and stores the answer
 * with the files it showed the model and the release as the commit. The
 * repository is saved through the admin-only route, and the per-app switch
 * keeps the code out of the prompt.
 */

import {
  afterAll, beforeAll, describe, expect,
  it,
} from "bun:test";
import { db } from "db";
import { permissionRules } from "db/schema/permissions";
import { ADMIN_HEADERS, startTestServer, type TestServer } from "./test-helpers";
import { identityId, oidcProvider } from "./oidc-provider";
import {
  ANSWER, connectAi, RELEASE, REPO,
  seedIssueWithSource, startAiStub,
} from "./ai-fixture";

let server: TestServer;
let issueId: string;
const stub = startAiStub();

type Suggestion = { text: string | null; model: string | null; refs: { path: string; from: number; to: number }[] | null; commit: string | null; failed: boolean };

const suggestion = async () =>
  (await (await fetch(`${server.baseUrl}/api/apps/${server.appId}/issues/${issueId}/suggestion`, { headers: ADMIN_HEADERS })).json()) as Suggestion;

async function generate(): Promise<Suggestion> {
  const posted = await fetch(`${server.baseUrl}/api/apps/${server.appId}/issues/${issueId}/suggestion`, {
    method: "POST",
    headers: ADMIN_HEADERS,
  });
  expect(posted.status).toBe(202);
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const current = await suggestion();
    if (current.text !== null || current.failed) return current;
    await Bun.sleep(300);
  }
  throw new Error("the suggestion never finished");
}

beforeAll(async () => {
  server = await startTestServer();
  expect((await connectAi(server, stub.url)).status).toBe(200);
  issueId = await seedIssueWithSource(server);
});

afterAll(() => {
  stub.stop();
  server?.stop();
});

describe("AI suggestion with source code", () => {
  it("saves the repository through the admin route and shows it on the app", async () => {
    const saved = await fetch(`${server.baseUrl}/api/apps/${server.appId}/repository`, {
      method: "PUT",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ repoUrl: REPO, repoBranch: "main" }),
    });
    expect(saved.status).toBe(200);
    const app = (await (await fetch(`${server.baseUrl}/api/apps/${server.appId}`, { headers: ADMIN_HEADERS })).json()) as {
      repoUrl: string;
      repoBranch: string;
    };
    expect(app).toMatchObject({ repoUrl: REPO, repoBranch: "main" });
  });

  it("sends the source of the failing frame, stores the answer, the files shown and the commit", async () => {
    const result = await generate();
    expect(result).toMatchObject({ text: ANSWER, model: "stub-model", commit: RELEASE, failed: false });
    expect(result.refs?.[0]).toMatchObject({ path: "src/cart.ts" });

    const prompt = stub.requests.at(-1)!;
    expect(prompt.user).toContain("total (src/cart.ts:2)");
    expect(prompt.user).toContain("reduce((a, b) => a + b)");
    expect(prompt.system).toContain("unified diff");
  });

  it("keeps the code out of the prompt when the app's switch is off, and stores no files", async () => {
    const off = await fetch(`${server.baseUrl}/api/apps/${server.appId}/ai-settings`, {
      method: "PUT",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ dailyLimit: null, autoMinRate: null, sendSource: false }),
    });
    expect(off.status).toBe(200);
    const result = await generate();
    expect(result.text).toBe(ANSWER);
    expect(result.refs).toBeNull();
    const prompt = stub.requests.at(-1)!;
    expect(prompt.user).not.toContain("CODE");
    expect(prompt.user).not.toContain("reduce((a, b)");
    expect(prompt.system).not.toContain("unified diff");
  });
});

describe("the app repository is for admins", () => {
  it("refuses a member who may write to the project, on the route and through PATCH", async () => {
    await db
      .insert(permissionRules)
      .values({ name: "e2e-writer", group: "e2e-writer", isEnabled: true, canWrite: true })
      .onConflictDoNothing();
    const grant = await fetch(`${server.baseUrl}/api/permissions/grants`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({
        identityId: identityId("e2e-writer"),
        label: "e2e writer",
        projectIds: [server.projectId],
        canWrite: true,
        isEnabled: true,
      }),
    });
    expect(grant.status).toBe(200);
    const writer = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${await oidcProvider.sign({ claims: { sub: "e2e-writer", groups: ["e2e-writer"] } })}`,
    };
    const url = `${server.baseUrl}/api/apps/${server.appId}`;
    const attempts = [
      await fetch(`${url}/repository`, { method: "PUT", headers: writer, body: JSON.stringify({ repoUrl: null, repoBranch: null }) }),
      await fetch(`${url}/source-map-token`, { headers: writer }),
      await fetch(url, { method: "PATCH", headers: writer, body: JSON.stringify({ name: "x", repoUrl: null }) }),
    ];
    expect(attempts.map((response) => response.status)).toEqual([403, 403, 400]);
    const app = (await (await fetch(url, { headers: ADMIN_HEADERS })).json()) as { repoUrl: string };
    expect(app.repoUrl).toBe(REPO);
  });
});
