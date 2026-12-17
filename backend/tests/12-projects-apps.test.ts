// Projects and apps across the services: ingest through an app's DSN, the
// Redis cache in front of it, the delete and duplicate jobs (backend/jobs), the
// flag stream and ClickHouse. Routes alone are covered by
// backend/unit/{projects,apps}.test.ts, the SQL by db/tests/.
import { describe, it, expect, spyOn } from "bun:test";
import { redis } from "bun";
import { appDAO, appSdkDAO } from "db/dao/apps";
import { issueDAO } from "db/dao/issues";
import { sourceMapDAO } from "db/dao/source-maps";
import { storeSourceMaps } from "../source-maps";
import { objectStore } from "../object-store";
import { db } from "db";
import { issues } from "db/schema/issues";
import { apps } from "db/schema/apps";
import { projects } from "db/schema/project";
import { featureFlags, segments } from "db/schema/feature-flags";
import { alertChannels } from "db/schema/alerts";
import { eq } from "drizzle-orm";
import { eventsDAO } from "clickhouse/dao/events";
import { cached, keys, version } from "../cache";
import {
  handleFetch as fetch,
  TEST_ORIGIN,
  waitForStoredEvent,
  makeApiRequest,
  waitFor,
} from "./test-helpers";
const apiRequest = makeApiRequest(() => TEST_ORIGIN);

interface AppResponse {
  id: string;
  projectId: string;
  publicKey: string;
}

// The value a reader would see now under the root's current version.
const cachedValue = async (root: string, field: string) =>
  redis.get(`${root}:${await version(root)}:${field}`);

const createProject = async (name: string) =>
  (await (await apiRequest("POST", "/api/projects", { name })).json()) as {
    id: string;
  };

const createApp = async (projectId: string, platform: string) =>
  (await (
    await apiRequest("POST", `/api/projects/${projectId}/apps`, {
      name: "a",
      platform,
    })
  ).json()) as AppResponse;

const store = (publicKey: string, message: string) =>
  fetch(`${TEST_ORIGIN}/api/1/store/`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Sentry-Auth": `Sentry sentry_key=${publicKey}`,
    },
    body: JSON.stringify({
      event_id: crypto.randomUUID(),
      level: "error",
      message,
    }),
  });

describe("Projects & Apps across services", () => {
  it("removes a project after its queued app cleanups finish", async () => {
    const project = await createProject("Queued app cleanup");
    const first = await createApp(project.id, "frontend");
    const second = await createApp(project.id, "frontend");
    for (const app of [first, second])
      await issueDAO.insert({ appId: app.id, fingerprint: "f", release: null, receivedAt: new Date().toISOString() });
    expect((await apiRequest("DELETE", `/api/projects/${project.id}`)).status).toBe(200);
    expect(await waitFor(() => db.$count(projects, eq(projects.id, project.id)), (count) => count === 0)).toBe(0);
    expect(await db.$count(apps, eq(apps.projectId, project.id))).toBe(0);
    expect(await db.$count(issues, eq(issues.appId, first.id))).toBe(0);
    expect(await db.$count(issues, eq(issues.appId, second.id))).toBe(0);
  });
  it("ingests through an app's DSN, then deletes the project and, by its job, its apps", async () => {
    const project = await createProject("Ingest Project");
    const app = await createApp(project.id, "frontend");

    const eventId = crypto.randomUUID();
    const ingested = await fetch(
      `${TEST_ORIGIN}/api/1/store/?sentry_key=${app.publicKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event_id: eventId,
          level: "error",
          message: "dsn ingestion test",
          environment: "test",
          release: "1.2.0",
        }),
      },
    );
    expect(ingested.ok).toBe(true);
    await waitForStoredEvent(eventId);

    const since = new Date(Date.now() - 86_400_000).toISOString();
    expect(
      await (
        await apiRequest(
          "GET",
          `/api/projects/${project.id}/events/count?since=${since}`,
        )
      ).json(),
    ).toEqual({ count: 1 });
    expect(
      await (
        await apiRequest(
          "GET",
          `/api/projects/${project.id}/releases?appIds=${app.id}`,
        )
      ).json(),
    ).toMatchObject([{ appId: app.id, release: "1.2.0" }]);

    // A flag, a segment and a channel, which the delete job removes too.
    const connection = (await (
      await apiRequest("POST", "/api/settings/alert-connections", {
        name: "c",
        type: "webhook",
        secrets: { url: "http://localhost:9999/hook" },
      })
    ).json()) as { id: string };
    for (const [path, body] of [
      ["feature-flags", { key: "f", type: "boolean", value: false }],
      ["feature-flags/segments", { name: "s", rules: [] }],
      ["channels", { name: "c", connectionId: connection.id }],
    ] as const)
      expect(
        (await apiRequest("POST", `/api/projects/${project.id}/${path}`, body))
          .ok,
      ).toBe(true);
    const children = () =>
      Promise.all(
        [featureFlags, segments, alertChannels].map((table) =>
          db.$count(table, eq(table.projectId, project.id)),
        ),
      );
    expect(await children()).toEqual([1, 1, 1]);

    expect(
      (await apiRequest("DELETE", `/api/projects/${project.id}`)).status,
    ).toBe(200);
    expect(
      (await apiRequest("GET", `/api/projects/${project.id}`)).status,
    ).toBe(404);
    // Its job deletes the flags, segments and channels, then the app, and
    // forgets the app's cached key.
    expect(
      await waitFor(children, (counts) => counts.every((n) => n === 0)),
    ).toEqual([0, 0, 0]);
    expect(
      await waitFor(
        async () => (await store(app.publicKey, "after delete")).status,
        (status) => status === 401,
      ),
    ).toBe(401);
    expect(await appDAO.findById(app.id)).toBeUndefined();
    // A repeat is still 200.
    expect(
      (await apiRequest("DELETE", `/api/projects/${project.id}`)).status,
    ).toBe(200);
  });

  it("rotates the DSN public key and invalidates the old key", async () => {
    const project = await createProject("Rotate Project");
    const app = await createApp(project.id, "frontend");
    expect((await store(app.publicKey, "before rotate")).ok).toBe(true);

    const rotated = (await (
      await apiRequest("POST", `/api/apps/${app.id}/rotate-key`)
    ).json()) as AppResponse;
    expect(rotated.publicKey).not.toBe(app.publicKey);

    expect((await store(app.publicKey, "old key")).status).toBe(401);
    expect((await store(rotated.publicKey, "new key")).ok).toBe(true);
  });

  it("stops accepting a rotated key for cached log pipelines", async () => {
    const project = await createProject("Log Cache Project");
    const app = await createApp(project.id, "service");
    const logUrl = `${TEST_ORIGIN}/api/${project.id.toUpperCase()}/logs?sentry_key=${app.publicKey}`;
    const record =
      '{"ts":"2026-10-28T23:01:02Z","severity":"ERROR","body":"cache probe","service":{"name":"checkout"}}';
    expect((await fetch(logUrl, { method: "POST", body: record })).status).toBe(
      400,
    );
    expect(
      (
        await apiRequest("PUT", `/api/apps/${app.id}/log-config`, {
          format: "json",
          regex: "",
          unmapped: "drop",
          version: 1,
          mappings: [{ target: "message", kind: "field", source: "body" }],
        })
      ).status,
    ).toBe(200);
    expect((await fetch(logUrl, { method: "POST", body: record })).status).toBe(
      200,
    );
    const root = keys.apps.byPublicKey(app.publicKey);
    expect(await cachedValue(root, "app")).not.toBeNull();

    expect(
      (await apiRequest("POST", `/api/apps/${app.id}/rotate-key`)).status,
    ).toBe(200);
    expect(await cachedValue(root, "app")).toBeNull();
    expect((await fetch(logUrl, { method: "POST", body: record })).status).toBe(
      401,
    );
  });

  it("clears an app's cached key that a push re-filled during its delete", async () => {
    const project = await createProject("Del");
    const app = await createApp(project.id, "backend");
    const remove = appDAO.delete;
    const spy = spyOn(appDAO, "delete").mockImplementationOnce((async (
      ...args: Parameters<typeof remove>
    ) => {
      await cached(keys.apps.byPublicKey(app.publicKey), {
        app: async () => app,
      });
      return remove(...args);
    }) as never);
    expect(
      (await apiRequest("DELETE", `/api/projects/${project.id}`)).status,
    ).toBe(200);
    try {
      expect(
        await waitFor(
          () => cachedValue(keys.apps.byPublicKey(app.publicKey), "app"),
          (value) => value === null,
        ),
      ).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("duplicates a project with its apps by the duplicate job", async () => {
    const source = await createProject("Source Project");
    await createApp(source.id, "frontend");

    const copied = await apiRequest(
      "POST",
      `/api/projects/${source.id}/duplicate`,
      { name: "Copy Project" },
    );
    expect(copied.status).toBe(200);
    const copy = (await copied.json()) as { id: string };
    const copiedApps = await waitFor(
      async () =>
        (await (
          await apiRequest("GET", `/api/projects/${copy.id}/apps`)
        ).json()) as AppResponse[],
      (apps) => apps.length === 1,
    );
    expect(copiedApps).toHaveLength(1);
  });

  it("deletes an app's issues, source maps and their bodies in its job", async () => {
    const project = await createProject("Maps");
    const app = await createApp(project.id, "frontend");
    await appSdkDAO.rotateToken(app.id);
    await storeSourceMaps(app.id, [
      { release: "1", dist: null, filename: "a.js.map", debugId: null, body: "{}" },
    ]);
    const [map] = await sourceMapDAO.find(app.id, "1", [], ["a.js"]);
    const body = objectStore().file(`sourcemaps/${app.id}/${map!.checksum}`);
    expect(await body.exists()).toBe(true);
    await issueDAO.insert({
      appId: app.id,
      fingerprint: "f",
      release: null,
      receivedAt: new Date().toISOString(),
    });

    expect((await apiRequest("DELETE", `/api/projects/${project.id}/apps/${app.id}`)).status).toBe(200);
    expect(
      await waitFor(
        () => body.exists(),
        (exists) => !exists,
      ),
    ).toBe(false);
    expect(await sourceMapDAO.find(app.id, "1", [], ["a.js"])).toEqual([]);
    expect(
      await waitFor(
        () => db.$count(issues, eq(issues.appId, app.id)),
        (count) => count === 0,
      ),
    ).toBe(0);
  });

  it("ends a deleted project's open flag stream", async () => {
    const project = await createProject("Streamed");
    const app = await createApp(project.id, "frontend");
    const stream = await fetch(
      `${TEST_ORIGIN}/ofrep/v1/events?sentry_key=${app.publicKey}`,
    );
    await apiRequest("DELETE", `/api/projects/${project.id}`);
    // The stream's keepalive re-checks the key and ends the stream.
    const reader = stream.body!.getReader();
    while (!(await reader.read()).done);
  }, 10000);

  it("counts a project's events of the last 24 hours at most", async () => {
    const projectId = crypto.randomUUID();
    const daysAgo = (days: number) =>
      new Date(Date.now() - days * 86_400_000).toISOString();
    await eventsDAO.insert(
      [daysAgo(2), daysAgo(0.5)].map((receivedAt) => ({
        id: crypto.randomUUID(),
        projectId,
        appId: crypto.randomUUID(),
        envelopeHeader: "{}",
        envelopeItems: "[]",
        release: "",
        receivedAt,
      })),
    );
    // An older `since` counts from 24 hours ago: the 2-day-old event is out.
    expect(await eventsDAO.countProjectEvents(projectId, daysAgo(3))).toEqual(
      { count: 1 },
    );
    expect(
      await eventsDAO.countProjectEvents(projectId, daysAgo(0.25)),
    ).toEqual({ count: 0 });
  });

  it("reads app releases from ClickHouse", async () => {
    expect(await eventsDAO.appReleases(crypto.randomUUID(), [])).toEqual([]);
    expect(
      await eventsDAO.appReleases(crypto.randomUUID(), [crypto.randomUUID()]),
    ).toEqual([]);
  });
});
