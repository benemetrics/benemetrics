import { beforeAll, describe, expect, it } from "bun:test";
import { forget, keys } from "../cache";
import {
  ADMIN_HEADERS,
  handleFetch,
  startTestApp,
  TEST_ORIGIN,
} from "./test-helpers";

let a1: { projectId: string; appId: string };
let a2: { projectId: string; appId: string };

beforeAll(async () => {
  const first = await startTestApp();
  const sibling = await handleFetch(
    `${TEST_ORIGIN}/api/projects/${first.projectId}/apps`,
    {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: "Sibling", platform: "backend" }),
    },
  );
  a1 = { projectId: first.projectId, appId: first.appId };
  a2 = {
    projectId: first.projectId,
    appId: ((await sibling.json()) as { id: string }).id,
  };
});

const rotate = async (appId: string) =>
  ((await (
    await handleFetch(`${TEST_ORIGIN}/api/apps/${appId}/query-key/rotate`, {
      method: "POST",
      headers: ADMIN_HEADERS,
    })
  ).json()) as { token: string }).token;
const read = (token: string | null, appId: string, path: string, scheme = "ApiKey") =>
  handleFetch(`${TEST_ORIGIN}/api/apps/${appId}/${path}`, {
    headers: token === null ? {} : { authorization: `${scheme} ${token}` },
  });

describe("an app's query key", () => {
  it("reads its own app's metrics routes and no other route or app", async () => {
    const token = await rotate(a1.appId);

    expect((await read(token, a1.appId, "metrics/stats?metric=duration")).status).toBe(200);
    expect((await read(token, a1.appId, "crash-free")).status).toBe(200);
    expect((await read(token, a1.appId, "releases")).status).toBe(200);
    expect((await read(token, a1.appId, "rules")).status).toBe(403);
    expect((await read(token, a2.appId, "metrics/stats?metric=duration")).status).toBe(404);
  });

  it("a rotated or revoked key stops at once, and a deleted app's once its cache is gone", async () => {
    const app = await startTestApp();
    const stats = "metrics/stats?metric=duration";
    const first = await rotate(app.appId);
    expect((await read(first, app.appId, stats)).status).toBe(200);

    const second = await rotate(app.appId);
    expect((await read(first, app.appId, stats)).status).toBe(401);
    expect((await read(second, app.appId, stats)).status).toBe(200);

    await handleFetch(`${TEST_ORIGIN}/api/apps/${app.appId}/query-key`, {
      method: "DELETE",
      headers: ADMIN_HEADERS,
    });
    expect((await read(second, app.appId, stats)).status).toBe(401);

    const third = await rotate(app.appId);
    expect((await read(third, app.appId, stats)).status).toBe(200);
    await handleFetch(
      `${TEST_ORIGIN}/api/projects/${app.projectId}/apps/${app.appId}`,
      { method: "DELETE", headers: ADMIN_HEADERS },
    );
    await forget(keys.apps.byQueryKey(Bun.SHA256.hash(third, "hex")));
    expect((await read(third, app.appId, stats)).status).toBe(401);
  });

  it("another scheme is not a key", async () => {
    const token = await rotate(a1.appId);
    expect((await read(token, a1.appId, "crash-free", "Basic")).status).toBe(401);
    expect((await read(null, a1.appId, "crash-free")).status).toBe(401);
  });
});
