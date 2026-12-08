import { describe, it, expect, spyOn } from "bun:test";
import { redis } from "bun";
import { projectDAO } from "db/dao/projects";
import { appDAO, appServiceDAO } from "db/dao/apps";
import { db } from "db";
import { issues } from "db/schema/issues";
import { featureFlags } from "db/schema/feature-flags";
import { projects } from "db/schema/project";
import { apps } from "db/schema/apps";
import { eq } from "drizzle-orm";
import { eventsDAO } from "clickhouse/dao/events";
import { cached, forget, keys, version } from "../cache";
import { FLAG_PING, nats, natsStream, TOPICS } from "../nats";
import { STREAM_CONSUMERS } from "../stream-consumers";
import { jetstream } from "@nats-io/jetstream";
import {
  handleFetch as fetch,
  TEST_ORIGIN,
  waitForStoredEvent,
  makeApiRequest,
  connectTestNats,
  makeEventPublisher,
  waitForConsumerAck,
} from "./test-helpers";
const apiRequest = makeApiRequest(() => TEST_ORIGIN);

const baseUrl = TEST_ORIGIN;

interface ProjectResponse {
  id: string;
  name: string;
  description: string;
  createdAt: string;
}

interface AppResponse {
  id: string;
  projectId: string;
  name: string;
  platform: string;
  publicKey: string;
  createdAt: string;
}

// The value a reader would see now under the root's current version.
const cachedValue = async (root: string, field: string) =>
  redis.get(`${root}:${await version(root)}:${field}`);

describe("Projects & Apps Management", () => {
  it("creates, lists, gets and deletes projects", async () => {
    const created = await apiRequest("POST", "/api/projects", {
      name: "Checkout Platform",
      description: "Payments and billing services",
    });
    expect(created.status).toBe(200);
    const data = (await created.json()) as ProjectResponse;
    expect(data.id).toBeDefined();
    expect(data.name).toBe("Checkout Platform");
    expect(data.description).toBe("Payments and billing services");

    const list = await apiRequest("GET", "/api/projects");
    expect(list.status).toBe(200);
    const body = (await list.json()) as ProjectResponse[];
    expect(body.some((p) => p.id === data.id)).toBe(true);

    const detail = await apiRequest("GET", `/api/projects/${data.id}`);
    expect(detail.status).toBe(200);

    const deleted = await apiRequest("DELETE", `/api/projects/${data.id}`);
    expect(deleted.status).toBe(200);

    const gone = await apiRequest("GET", `/api/projects/${data.id}`);
    expect(gone.status).toBe(404);
  });

  it("paginates the project list newest-first without repeating", async () => {
    for (let index = 0; index < 3; index += 1) {
      const response = await apiRequest("POST", "/api/projects", {
        name: `Paged Project ${Date.now()}-${index}`,
      });
      expect(response.status).toBe(200);
    }

    const first = (await (
      await apiRequest("GET", "/api/projects?limit=2")
    ).json()) as ProjectResponse[];
    expect(first).toHaveLength(2);

    const cursor = first[1]!.id;
    const second = (await (
      await apiRequest("GET", `/api/projects?limit=2&cursor=${cursor}`)
    ).json()) as ProjectResponse[];

    const firstIds = new Set(first.map((project) => project.id));
    expect(second.some((project) => firstIds.has(project.id))).toBe(false);
    expect(second.every((project) => project.id < cursor)).toBe(true);
  });

  it("returns 400 when name is missing", async () => {
    const response = await apiRequest("POST", "/api/projects", {});
    expect(response.status).toBe(400);
  });

  it("rejects project creation without admin auth and creates nothing", async () => {
    const response = await fetch(`${baseUrl}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "NoSideEffect" }),
    });
    expect(response.status).toBe(401);
    const list = await apiRequest("GET", "/api/projects");
    const body = (await list.json()) as ProjectResponse[];
    expect(body.some((p) => p.name === "NoSideEffect")).toBe(false);
  });

  it("creates an app inside a project with the default app creation path", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "App Project",
    });
    expect(project.status).toBe(200);
    const projectData = (await project.json()) as { id: string };

    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "Checkout App", platform: "frontend" },
    );
    expect(app.status).toBe(200);
    const appData = (await app.json()) as AppResponse;
    expect(appData.id).toBeDefined();
    expect(appData.projectId).toBe(projectData.id);
    expect(appData.name).toBe("Checkout App");
    expect(appData.publicKey).toBeDefined();
  });

  it("creates an app with a custom platform", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Platform Project",
    });
    expect(project.status).toBe(200);
    const projectData = (await project.json()) as { id: string };

    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "iOS App", platform: "mobile" },
    );
    expect(app.status).toBe(200);
    const appData = (await app.json()) as AppResponse;
    expect(appData.platform).toBe("mobile");
  });

  it("rejects app creation without a platform", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Platform Required Project",
    });
    expect(project.status).toBe(200);
    const projectData = (await project.json()) as { id: string };

    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "No Platform App" },
    );
    expect(app.status).toBe(400);
    const unknown = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "Unknown Platform App", platform: "javascript" },
    );
    expect(unknown.status).toBe(400);
  });

  it("edits a project and an app", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Editable Project",
      description: "old",
    });
    expect(project.status).toBe(200);
    const projectData = (await project.json()) as ProjectResponse;

    const patchedProject = await apiRequest(
      "PATCH",
      `/api/projects/${projectData.id}`,
      { name: "Renamed Project", description: "new" },
    );
    expect(patchedProject.status).toBe(200);
    const projectBody = (await patchedProject.json()) as ProjectResponse;
    expect(projectBody.name).toBe("Renamed Project");
    expect(projectBody.description).toBe("new");

    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "Old App", platform: "frontend" },
    );
    expect(app.status).toBe(200);
    const appData = (await app.json()) as AppResponse;

    const patchedApp = await apiRequest("PATCH", `/api/apps/${appData.id}`, {
      name: "New App",
    });
    expect(patchedApp.status).toBe(200);
    const appBody = (await patchedApp.json()) as AppResponse;
    expect(appBody.name).toBe("New App");
    expect(appBody.platform).toBe("frontend");

    const replatformed = await apiRequest("PATCH", `/api/apps/${appData.id}`, {
      name: "New App",
      platform: "service",
    });
    expect(replatformed.status).toBe(400);

    const missingProject = await apiRequest(
      "PATCH",
      `/api/projects/${crypto.randomUUID()}`,
      { name: "x" },
    );
    expect(missingProject.status).toBe(404);

    const missingApp = await apiRequest(
      "PATCH",
      `/api/apps/${crypto.randomUUID()}`,
      { name: "x" },
    );
    expect(missingApp.status).toBe(404);
  });

  it("deletes an app", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Delete App Project",
    });
    expect(project.status).toBe(200);
    const projectData = (await project.json()) as { id: string };

    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "To Delete", platform: "frontend" },
    );
    expect(app.status).toBe(200);
    const appData = (await app.json()) as { id: string };

    const deleted = await apiRequest("DELETE", `/api/apps/${appData.id}`);
    expect(deleted.status).toBe(200);

    const gone = await apiRequest("GET", `/api/apps/${appData.id}`);
    expect(gone.status).toBe(404);
  });

  it("clears an app's cached key that a push re-filled during the project delete", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Del" })
    ).json()) as { id: string };
    const app = (await (
      await apiRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "a",
        platform: "backend",
      })
    ).json()) as AppResponse;
    const remove = projectDAO.delete;
    const spy = spyOn(projectDAO, "delete").mockImplementationOnce((async (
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
    spy.mockRestore();
    expect(
      await cachedValue(keys.apps.byPublicKey(app.publicKey), "app"),
    ).toBeNull();
  });

  it("rejects a malformed list cursor with 400", async () => {
    const listed = await apiRequest("GET", "/api/projects?cursor=not-a-uuid");
    expect(listed.status).toBe(400);
  });

  it("duplicates a project with its apps", async () => {
    const source = await apiRequest("POST", "/api/projects", {
      name: "Source Project",
    });
    expect(source.status).toBe(200);
    const sourceData = (await source.json()) as { id: string };

    await apiRequest("POST", `/api/projects/${sourceData.id}/apps`, {
      name: "Source App",
      platform: "frontend",
    });

    const copied = await apiRequest(
      "POST",
      `/api/projects/${sourceData.id}/duplicate`,
      {
        name: "Copy Project",
      },
    );
    expect(copied.status).toBe(200);
    const copyData = (await copied.json()) as { id: string };
    const copiedApps = (await (
      await apiRequest("GET", `/api/projects/${copyData.id}/apps`)
    ).json()) as AppResponse[];
    expect(copiedApps).toHaveLength(1);
    expect(copiedApps[0]!.name).toBe("Source App");
  });

  it("keeps a duplicate's default name within 200 characters", async () => {
    const source = (await (
      await apiRequest("POST", "/api/projects", {
        name: "x".repeat(200),
        description: "kept",
      })
    ).json()) as ProjectResponse;
    const copied = await apiRequest(
      "POST",
      `/api/projects/${source.id}/duplicate`,
      {},
    );
    expect(copied.status).toBe(200);
    const copy = (await copied.json()) as ProjectResponse;
    expect(copy.name).toBe(`${"x".repeat(193)} (copy)`);
    expect(copy.description).toBe("kept");

    const missing = await apiRequest(
      "POST",
      `/api/projects/${crypto.randomUUID()}/duplicate`,
      {},
    );
    expect(missing.status).toBe(404);
  });

  it("caps a project description at 1000 characters", async () => {
    const tooLong = await apiRequest("POST", "/api/projects", {
      name: "Long",
      description: "d".repeat(1001),
    });
    expect(tooLong.status).toBe(400);
    const project = (await (
      await apiRequest("POST", "/api/projects", {
        name: "Long",
        description: "d".repeat(1000),
      })
    ).json()) as ProjectResponse;
    const patched = await apiRequest("PATCH", `/api/projects/${project.id}`, {
      description: "d".repeat(1001),
    });
    expect(patched.status).toBe(400);
  });

  it("ingests an event through a generated app DSN", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Ingest Project",
    });
    expect(project.status).toBe(200);
    const projectData = (await project.json()) as { id: string };

    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "Ingest App", platform: "frontend" },
    );
    expect(app.status).toBe(200);
    const appData = (await app.json()) as AppResponse;

    const eventId = crypto.randomUUID();
    const ingested = await fetch(
      `${baseUrl}/api/1/store/?sentry_key=${appData.publicKey}`,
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

    const stats = await apiRequest(
      "GET",
      `/api/projects/${projectData.id}/overview`,
    );
    expect(stats.status).toBe(200);
    expect(await stats.json()).toMatchObject({
      flags: 0,
      events: [{ appId: appData.id, events24h: 1, release: "1.2.0" }],
    });
    // An app the project no longer lists (deleted, its events kept until
    // retention) is not read.
    expect(
      await eventsDAO.projectStats([{ id: projectData.id, apps: [] }]),
    ).toEqual([]);
  });

  it("rotates the DSN public key and invalidates the old key", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Rotate Project",
    });
    expect(project.status).toBe(200);
    const projectData = (await project.json()) as { id: string };

    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "Rotate App", platform: "frontend" },
    );
    expect(app.status).toBe(200);
    const appData = (await app.json()) as AppResponse;
    const oldKey = appData.publicKey;

    const before = await fetch(`${baseUrl}/api/1/store/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sentry-Auth": `Sentry sentry_key=${oldKey}`,
      },
      body: JSON.stringify({
        event_id: crypto.randomUUID(),
        level: "error",
        message: "before rotate",
      }),
    });
    expect(before.ok).toBe(true);

    const rotated = await apiRequest(
      "POST",
      `/api/apps/${appData.id}/rotate-key`,
    );
    expect(rotated.status).toBe(200);
    const rotatedData = (await rotated.json()) as AppResponse;
    expect(rotatedData.publicKey).not.toBe(oldKey);

    const detail = await apiRequest("GET", `/api/apps/${appData.id}`);
    expect(detail.status).toBe(200);
    expect((await detail.json()).publicKey).toBe(rotatedData.publicKey);

    const withOld = await fetch(`${baseUrl}/api/1/store/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sentry-Auth": `Sentry sentry_key=${oldKey}`,
      },
      body: JSON.stringify({
        event_id: crypto.randomUUID(),
        level: "error",
        message: "after rotate old key",
      }),
    });
    expect(withOld.status).toBe(401);

    const withNew = await fetch(`${baseUrl}/api/1/store/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sentry-Auth": `Sentry sentry_key=${rotatedData.publicKey}`,
      },
      body: JSON.stringify({
        event_id: crypto.randomUUID(),
        level: "error",
        message: "after rotate new key",
      }),
    });
    expect(withNew.ok).toBe(true);
  });

  it("clears a scrape target", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Scrape Project",
    });
    const projectData = (await project.json()) as { id: string };
    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "Scraped App", platform: "service" },
    );
    const appData = (await app.json()) as { id: string };

    const set = await apiRequest(
      "PUT",
      `/api/apps/${appData.id}/scrape-config`,
      {
        url: "http://metrics.local/metrics",
        frequency: 60,
        prefixes: [],
      },
    );
    expect(set.status).toBe(200);

    const cleared = await apiRequest(
      "DELETE",
      `/api/apps/${appData.id}/scrape-config`,
    );
    expect(cleared.status).toBe(200);
    const reread = await apiRequest("GET", `/api/apps/${appData.id}`);
    expect(await reread.json()).toMatchObject({
      logConfig: null,
      scrapeConfig: null,
    });
  });

  it("keeps log and scrape setup to service apps", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Platform Guard",
    });
    const { id: projectId } = (await project.json()) as { id: string };
    const sdkApp = (await (
      await apiRequest("POST", `/api/projects/${projectId}/apps`, {
        name: "SDK App",
        platform: "backend",
      })
    ).json()) as { id: string; publicKey: string };

    expect(
      await (await apiRequest("GET", `/api/apps/${sdkApp.id}`)).json(),
    ).toMatchObject({ logConfig: null, scrapeConfig: null });
    for (const [method, path, body] of [
      [
        "PUT",
        "log-config",
        {
          format: "json",
          regex: "",
          mappings: [],
          unmapped: "drop",
          version: 1,
        },
      ],
      [
        "PUT",
        "scrape-config",
        { url: "http://metrics.local/metrics", frequency: 60, prefixes: [] },
      ],
    ] as const) {
      expect(
        (await apiRequest(method, `/api/apps/${sdkApp.id}/${path}`, body))
          .status,
      ).toBe(409);
    }
    // Nothing to clear on a non-service app: the delete is a no-op 200.
    expect(
      (await apiRequest("DELETE", `/api/apps/${sdkApp.id}/scrape-config`))
        .status,
    ).toBe(200);
    const logs = await fetch(
      `${TEST_ORIGIN}/api/1/logs?sentry_key=${sdkApp.publicKey}`,
      { method: "POST", body: '{"message":"x"}\n' },
    );
    expect(logs.status).toBe(400);

    await expect(
      appServiceDAO.set(sdkApp.id, { logConfig: null }),
    ).rejects.toThrow();
  });

  it("gives no source map token to a service app", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Token Guard",
    });
    const { id: projectId } = (await project.json()) as { id: string };
    const app = (await (
      await apiRequest("POST", `/api/projects/${projectId}/apps`, {
        name: "Service",
        platform: "service",
      })
    ).json()) as { id: string };
    expect(
      (await apiRequest("POST", `/api/apps/${app.id}/source-map-token/rotate`))
        .status,
    ).toBe(400);
  });

  it("rejects an unsupported log regex (400) and accepts a safe one", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Log Regex Guard",
    });
    const projectData = (await project.json()) as { id: string };
    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "Regex App", platform: "service" },
    );
    const appData = (await app.json()) as { id: string };

    const unsupported = await apiRequest(
      "PUT",
      `/api/apps/${appData.id}/log-config`,
      {
        format: "regex",
        regex: "(?<m>a(?=b))",
        mappings: [],
        unmapped: "drop",
        version: 1,
      },
    );
    expect(unsupported.status).toBe(400);

    const safe = await apiRequest("PUT", `/api/apps/${appData.id}/log-config`, {
      format: "regex",
      regex: "^(?<ts>\\S+) (?<level>\\w+) (?<msg>.*)$",
      mappings: [],
      unmapped: "drop",
      version: 1,
    });
    expect(safe.status).toBe(200);
    expect(
      ((await safe.json()) as { logConfig: { regex: string } }).logConfig.regex,
    ).toContain("(?<msg>");
  });

  it("rejects malformed log and scrape configs instead of coercing them", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Config Schema",
    });
    const projectData = (await project.json()) as { id: string };
    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "Schema App", platform: "service" },
    );
    const appData = (await app.json()) as { id: string };
    const log = (body: Record<string, unknown>) =>
      apiRequest("PUT", `/api/apps/${appData.id}/log-config`, {
        format: "json",
        regex: "",
        mappings: [],
        unmapped: "drop",
        version: 1,
        ...body,
      });
    expect((await log({})).status).toBe(200);
    expect((await log({ format: "xml" })).status).toBe(400);
    expect(
      (await log({ mappings: [{ target: "message", kind: "magic" }] })).status,
    ).toBe(400);
    expect((await log({ version: 0 })).status).toBe(400);
    const scrape = (
      frequency: number,
      url = "https://metrics.example.com/metrics",
    ) =>
      apiRequest("PUT", `/api/apps/${appData.id}/scrape-config`, {
        url,
        frequency,
        prefixes: [],
      });
    expect((await scrape(60, "http://")).status).toBe(400);
    expect((await scrape(60, "https:///metrics")).status).toBe(400);
    expect((await scrape(30)).status).toBe(400);
    expect((await scrape(7200)).status).toBe(400);
    expect((await scrape(60.5)).status).toBe(400);
  });

  it("rejects a scrape target on a disallowed address", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Scrape Guard",
    });
    const projectData = (await project.json()) as { id: string };
    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "Guarded App", platform: "frontend" },
    );
    const appData = (await app.json()) as { id: string };

    const denied = await apiRequest(
      "PUT",
      `/api/apps/${appData.id}/scrape-config`,
      {
        url: "http://169.254.169.254/latest/meta-data",
        frequency: 60,
        prefixes: [],
      },
    );
    expect(denied.status).toBe(400);
  });

  it("keeps an app and its project when the purge cannot be queued", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Unpurged" })
    ).json()) as { id: string };
    const app = (await (
      await apiRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "kept",
        platform: "backend",
      })
    ).json()) as AppResponse;
    for (const path of [
      `/api/apps/${app.id}?purge=true`,
      `/api/projects/${project.id}?purge=true`,
    ]) {
      // Only the purge fails: other in-process publishes must go through.
      const publish = natsStream.publish.bind(natsStream);
      const spy = spyOn(natsStream, "publish").mockImplementation(
        (subject, ...rest) =>
          subject === TOPICS.APP_PURGE
            ? Promise.reject(new Error("NATS down"))
            : publish(subject, ...rest),
      );
      expect((await apiRequest("DELETE", path)).status).toBe(500);
      spy.mockRestore();
      expect((await apiRequest("GET", `/api/apps/${app.id}`)).status).toBe(200);
    }
  });

  it("forgets a deleted app's access", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Forget" })
    ).json()) as { id: string };
    const app = (await (
      await apiRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "forget",
        platform: "service",
      })
    ).json()) as AppResponse;
    expect((await apiRequest("GET", `/api/apps/${app.id}`)).status).toBe(200);
    // The access answer lives in the scopes tree: the delete retires it.
    const before = await version(keys.scopes);
    await apiRequest("DELETE", `/api/apps/${app.id}`);
    expect(await version(keys.scopes)).not.toBe(before);
    expect((await apiRequest("GET", `/api/apps/${app.id}`)).status).toBe(404);
  });

  it("finds an app created outside the API", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Unseen" })
    ).json()) as { id: string };
    const seen = (await (
      await apiRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "seen",
        platform: "service",
      })
    ).json()) as AppResponse;
    expect((await apiRequest("GET", `/api/apps/${seen.id}`)).status).toBe(200);
    const unseen = (await appDAO.create({
      projectId: project.id,
      name: "unseen",
      platform: "service",
    }))!;
    // Access is asked per project, so a new app needs no cache reset.
    expect((await apiRequest("GET", `/api/apps/${unseen.id}`)).status).toBe(
      200,
    );
  });

  it("answers 404 when the app is gone after the access check", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Gone" })
    ).json()) as { id: string };
    const app = (await (
      await apiRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "gone",
        platform: "service",
      })
    ).json()) as AppResponse;
    expect((await apiRequest("GET", `/api/apps/${app.id}`)).status).toBe(200);
    await appDAO.delete(app.id, () => {});
    for (const [method, path, body] of [
      ["PATCH", "", { name: "renamed" }],
      ["POST", "/rotate-key", undefined],
      ["POST", "/source-map-token/rotate", undefined],
    ] as const)
      expect(
        (await apiRequest(method, `/api/apps/${app.id}${path}`, body)).status,
      ).toBe(404);
    expect(
      (
        await apiRequest("PUT", `/api/apps/${app.id}/log-config`, {
          format: "json",
          regex: "",
          unmapped: "drop",
          version: 1,
          mappings: [],
        })
      ).status,
    ).toBe(409);
  });

  it("stops accepting a rotated key for cached log pipelines", async () => {
    const project = await apiRequest("POST", "/api/projects", {
      name: "Log Cache Project",
    });
    const projectData = (await project.json()) as { id: string };
    const app = await apiRequest(
      "POST",
      `/api/projects/${projectData.id}/apps`,
      { name: "Logged App", platform: "service" },
    );
    const appData = (await app.json()) as { id: string; publicKey: string };

    const logUrl = `${baseUrl}/api/${projectData.id.toUpperCase()}/logs?sentry_key=${appData.publicKey}`;
    const record =
      '{"ts":"2026-10-28T23:01:02Z","severity":"ERROR","body":"cache probe","service":{"name":"checkout"}}';
    const unset = await fetch(logUrl, { method: "POST", body: record });
    expect(unset.status).toBe(400);
    expect(((await unset.json()) as { error: string }).error).toContain(
      "Logs need a service app with a saved log setup",
    );
    expect(
      (
        await apiRequest("PUT", `/api/apps/${appData.id}/log-config`, {
          format: "json",
          regex: "",
          unmapped: "drop",
          version: 1,
          mappings: [{ target: "message", kind: "field", source: "body" }],
        })
      ).status,
    ).toBe(200);
    const warm = await fetch(logUrl, { method: "POST", body: record });
    expect(warm.status).toBe(200);
    const root = keys.apps.byPublicKey(appData.publicKey);
    expect(await cachedValue(root, "app")).not.toBeNull();

    const rotated = await apiRequest(
      "POST",
      `/api/apps/${appData.id}/rotate-key`,
    );
    expect(rotated.status).toBe(200);
    expect(await cachedValue(root, "app")).toBeNull();

    const stale = await fetch(logUrl, { method: "POST", body: record });
    expect(stale.status).toBe(401);
  });

  it("ends a deleted project's open flag stream", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Streamed" })
    ).json()) as { id: string };
    const app = (await (
      await apiRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "a",
        platform: "frontend",
      })
    ).json()) as AppResponse;
    const timer = setInterval(() => nats.publish(FLAG_PING), 100);
    const stream = await fetch(
      `${baseUrl}/ofrep/v1/events?sentry_key=${app.publicKey}`,
    );
    await apiRequest("DELETE", `/api/projects/${project.id}`);
    const reader = stream.body!.getReader();
    try {
      while (!(await reader.read()).done);
    } finally {
      clearInterval(timer);
    }
  }, 10000);

  it("drops a queued event whose project was deleted", async () => {
    const connection = await connectTestNats();
    const id = crypto.randomUUID();
    const [projectId, appId] = [crypto.randomUUID(), crypto.randomUUID()];
    const digest = {
      eventId: id,
      fingerprint: "gone",
      title: "gone",
      culprit: null,
      level: "error",
      type: "error",
      release: null,
      environment: null,
      user: null,
      tags: {},
    };
    try {
      const { seq } = await makeEventPublisher(() => jetstream(connection))(
        {
          id,
          projectId,
          appId,
          envelopeHeader: "{}",
          envelopeItems: "[]",
          receivedAt: new Date().toISOString(),
          issueEvents: JSON.stringify([digest]),
        },
        projectId,
        appId,
      );
      await waitForConsumerAck(STREAM_CONSUMERS.events, seq);
    } finally {
      await connection.close();
    }
    expect(await eventsDAO.findById(id)).toBeUndefined();
  });

  it("serves a project overview while ClickHouse is down", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "No CH" })
    ).json()) as { id: string };
    spyOn(eventsDAO, "projectStats").mockRejectedValueOnce(new Error("down"));
    const overview = await apiRequest(
      "GET",
      `/api/projects/${project.id}/overview`,
    );
    expect(overview.status).toBe(200);
    expect(await overview.json()).toMatchObject({
      flags: 0,
      apps: [],
      events: [],
    });
  });

  it("counts a project's flags and open issues per app", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Counted" })
    ).json()) as { id: string };
    const other = (await (
      await apiRequest("POST", "/api/projects", { name: "Other" })
    ).json()) as { id: string };
    const app = (await appDAO.create({
      projectId: project.id,
      name: "a",
      platform: "backend",
    }))!;
    const otherApp = (await appDAO.create({
      projectId: other.id,
      name: "b",
      platform: "backend",
    }))!;
    const lastSeen = new Date().toISOString();
    await db.insert(issues).values([
      { appId: app.id, fingerprint: "1", lastSeen },
      { appId: app.id, fingerprint: "2", lastSeen },
      { appId: app.id, fingerprint: "3", lastSeen, status: "resolved" },
      { appId: otherApp.id, fingerprint: "1", lastSeen },
    ]);
    await db.insert(featureFlags).values([
      { projectId: project.id, key: "a", type: "boolean" },
      { projectId: other.id, key: "a", type: "boolean" },
    ]);
    spyOn(eventsDAO, "projectStats").mockResolvedValueOnce([]);
    const detail = await apiRequest(
      "GET",
      `/api/projects/${project.id}/overview`,
    );
    expect(await detail.json()).toEqual({
      id: project.id,
      name: "Counted",
      description: "",
      updatedAt: expect.any(String),
      canWrite: true,
      flags: 1,
      apps: [{ id: app.id, name: "a", platform: "backend", openIssues: 2 }],
      events: [],
    });
    expect(
      (await apiRequest("GET", `/api/projects/${crypto.randomUUID()}/overview`))
        .status,
    ).toBe(404);

    const events = [
      { projectId: project.id, appId: app.id, events24h: 5, release: "1.0" },
      { projectId: other.id, appId: otherApp.id, events24h: 9, release: "" },
    ];
    const statsOf = spyOn(eventsDAO, "projectStats").mockResolvedValueOnce(
      events,
    );
    const overview = (await (
      await apiRequest("GET", "/api/projects/overview?limit=200")
    ).json()) as { projects: Record<string, unknown>[]; events: unknown };
    // The listed rows, whose apps bound the stats.
    expect(statsOf.mock.lastCall![0].map(({ id }) => id)).toEqual(
      overview.projects.map(({ id }) => id as string),
    );
    expect(overview.events).toEqual(events);
    expect(overview.projects.find(({ id }) => id === project.id)).toEqual({
      id: project.id,
      name: "Counted",
      description: "",
      updatedAt: expect.any(String),
      apps: [{ id: app.id, name: "a", platform: "backend", openIssues: 2 }],
      canWrite: true,
    });
  });

  it("caps a project at 200 apps", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Full" })
    ).json()) as { id: string };
    await db
      .update(projects)
      .set({ appCount: 199 })
      .where(eq(projects.id, project.id));
    const create = () =>
      apiRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "app",
        platform: "service",
      });
    const last = await create();
    expect(last.status).toBe(200);
    expect((await create()).status).toBe(409);
    // A delete frees the slot.
    const { id } = (await last.json()) as AppResponse;
    expect((await apiRequest("DELETE", `/api/apps/${id}`)).status).toBe(200);
    expect((await create()).status).toBe(200);
  });

  it("never deletes a project's apps by cascade", async () => {
    // The project delete returns every app it deletes (cache and purge);
    // one it did not see must fail the delete, not vanish with the project.
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Kept apps" })
    ).json()) as { id: string };
    const app = await appDAO.create({
      projectId: project.id,
      name: "a",
      platform: "service",
    });
    await expect(
      db
        .delete(projects)
        .where(eq(projects.id, project.id))
        .then(() => {}),
    ).rejects.toThrow();
    expect(await appDAO.findById(app!.id)).toBeDefined();
  });

  it("answers 409 and deletes nothing when the project delete misses an app", async () => {
    // 201 apps, written past the 200-app cap: the delete takes 200, and the
    // one left fails the project's foreign key, as an app created during
    // the delete would.
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Overfull" })
    ).json()) as { id: string };
    await db.insert(apps).values(
      Array.from({ length: 201 }, (_, i) => ({
        projectId: project.id,
        name: `app-${i}`,
        platform: "service",
      })),
    );
    expect(
      (await apiRequest("DELETE", `/api/projects/${project.id}`)).status,
    ).toBe(409);
    expect(
      (await apiRequest("GET", `/api/projects/${project.id}`)).status,
    ).toBe(200);
    expect(
      await db.$count(apps, eq(apps.projectId, project.id)),
    ).toBe(201);
  });

  it("returns each app once when apps and their project are deleted together", async () => {
    for (let round = 0; round < 10; round += 1) {
      const project = (await (
        await apiRequest("POST", "/api/projects", { name: "Racing" })
      ).json()) as { id: string };
      const created = await Promise.all(
        [1, 2, 3].map(() =>
          appDAO.create({ projectId: project.id, name: "a", platform: "service" }),
        ),
      );
      const ids = created.map((app) => app!.id);
      const [first] = ids;
      const deleted = await Promise.all([
        appDAO.delete(first!, () => {}),
        appDAO.delete(first!, () => {}),
        ...ids.slice(1).map((id) => appDAO.delete(id, () => {})),
        projectDAO.delete(project.id, () => {}),
      ]);
      // Each app is returned by exactly one of the deletes.
      expect(
        deleted
          .flat()
          .map(({ id }) => id)
          .sort(),
      ).toEqual([...ids].sort());
    }
    // Two deletes of one app free one slot.
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Counted twice" })
    ).json()) as { id: string };
    const [kept, gone] = await Promise.all(
      [1, 2].map(() =>
        appDAO.create({ projectId: project.id, name: "a", platform: "service" }),
      ),
    );
    await Promise.all([
      appDAO.delete(gone!.id, () => {}),
      appDAO.delete(gone!.id, () => {}),
    ]);
    const [row] = await db
      .select({ appCount: projects.appCount })
      .from(projects)
      .where(eq(projects.id, project.id));
    expect(row?.appCount).toBe(1);
    expect(kept).toBeDefined();
  });

  it("rejects an empty project patch (400)", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Unchanged" })
    ).json()) as { id: string };
    expect(
      (await apiRequest("PATCH", `/api/projects/${project.id}`, {})).status,
    ).toBe(400);
  });

  it("reads per-app event stats for several projects from ClickHouse", async () => {
    expect(await eventsDAO.projectStats([])).toEqual([]);
    expect(
      await eventsDAO.projectStats([
        { id: crypto.randomUUID(), apps: [{ id: crypto.randomUUID() }] },
        { id: crypto.randomUUID(), apps: [] },
      ]),
    ).toEqual([]);
  });
});

describe("Project search", () => {
  const search = async (query: string) =>
    (await (
      await apiRequest("GET", `/api/projects/search?${query}`)
    ).json()) as { id: string; name: string; linked?: boolean }[];

  it("finds projects by name prefix, case-insensitive, in name order", async () => {
    const prefix = `s${crypto.randomUUID().slice(0, 8)}`;
    for (const name of ["Beta", "alpine", "Alpha"])
      await projectDAO.create({ name: `${prefix}${name}` });

    expect((await search(`q=${prefix}AL`)).map(({ name }) => name)).toEqual([
      `${prefix}Alpha`,
      `${prefix}alpine`,
    ]);
    // A wildcard is a plain character, not a pattern.
    expect(await search(`q=${prefix}%25`)).toEqual([]);

    // Page by page, the cursor being the last row's id and name.
    const names: string[] = [];
    let last: { id: string; name: string } | undefined;
    for (let page = 0; page < 4; page++) {
      const cursor = last
        ? `&cursor=${last.id}&cursorName=${encodeURIComponent(last.name)}`
        : "";
      const rows = await search(`q=${prefix.toUpperCase()}&limit=1${cursor}`);
      names.push(...rows.map(({ name }) => name));
      last = rows.at(-1);
    }
    expect(names).toEqual([`${prefix}Alpha`, `${prefix}alpine`, `${prefix}Beta`]);
  });

  it("marks the projects a rule or grant links, past the 200 its list names", async () => {
    const prefix = `m${crypto.randomUUID().slice(0, 8)}`;
    const ids: string[] = [];
    for (let i = 0; i < 201; i++)
      ids.push((await projectDAO.create({ name: `${prefix}${String(i).padStart(3, "0")}` })).id);
    const linkedOf = async (source: string) =>
      (await search(`q=${prefix}&limit=200&source=${source}`)).map(
        ({ linked }) => linked,
      );

    // The rule links every project; the 201st is still marked.
    const rule = (await (
      await apiRequest("POST", "/api/permissions/rules", {
        name: `marks-${prefix}`,
        projectIds: ids.slice(0, 100),
      })
    ).json()) as { id: string };
    for (const chunk of [ids.slice(100, 200), ids.slice(200)]) {
      const patched = await apiRequest(
        "PATCH",
        `/api/permissions/rules/${rule.id}`,
        { addProjectIds: chunk },
      );
      expect(patched.status, await patched.clone().text()).toBe(200);
    }
    expect(
      (
        await search(
          `q=${prefix}200&source=${rule.id}`,
        )
      )[0],
    ).toMatchObject({ id: ids[200], linked: true });
    expect((await linkedOf(rule.id)).every(Boolean)).toBe(true);

    // A grant links one; without a source nothing is marked.
    const grant = (await (
      await apiRequest("POST", "/api/permissions/grants", {
        identityId: `marks-${prefix}`,
        projectIds: [ids[0]],
      })
    ).json()) as { id: string };
    expect((await linkedOf(grant.id)).filter(Boolean)).toHaveLength(1);
    expect((await search(`q=${prefix}000`))[0]).not.toHaveProperty("linked");
  });

  it("lists every project in name order for an empty search", async () => {
    const rows = await search("limit=200");
    expect(rows.length).toBeGreaterThan(0);
    const keys = rows.map(({ name }) => name.toLowerCase());
    expect(keys).toEqual(keys.toSorted());
  });
});

describe("Versioned cache", () => {
  it("serves a filled value until the root is forgotten", async () => {
    const root = `test:${crypto.randomUUID()}`;
    await cached(root, { value: async () => "first" });
    expect((await cached(root, { value: async () => "second" })).value).toBe(
      "first",
    );
    await forget(root);
    expect((await cached(root, { value: async () => "second" })).value).toBe(
      "second",
    );
  });

  it("keeps a slow reader's stale fill out of the new version", async () => {
    const root = `test:${crypto.randomUUID()}`;
    // The reader misses, then the writer commits and forgets before the
    // reader's fill lands.
    const slow = cached(root, {
      value: async () => {
        await forget(root);
        return "stale";
      },
    });
    expect((await slow).value).toBe("stale");
    expect((await cached(root, { value: async () => "fresh" })).value).toBe(
      "fresh",
    );
  });

  it("never caches a miss", async () => {
    const root = `test:${crypto.randomUUID()}`;
    let loads = 0;
    const load = async () => {
      loads += 1;
      return undefined;
    };
    expect(await cached(root, { value: load })).toEqual({ value: null });
    await cached(root, { value: load });
    expect(loads).toBe(2);
    expect(await cachedValue(root, "value")).toBeNull();
  });
});
