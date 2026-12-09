import { describe, it, expect, spyOn } from "bun:test";
import { redis } from "bun";
import { projectDAO } from "db/dao/projects";
import { appDAO, appSdkDAO, appServiceDAO } from "db/dao/apps";
import { issueDAO } from "db/dao/issues";
import { sourceMapDAO } from "db/dao/source-maps";
import { storeSourceMaps } from "../source-maps";
import { objectStore } from "../object-store";
import { alertRuleDAO } from "db/dao/alerts/rules";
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
  uniq,
  connectTestNats,
  makeEventPublisher,
  waitForConsumerAck,
  waitFor,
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

    // Deleted at once; the queued job deletes its apps.
    const gone = await apiRequest("GET", `/api/projects/${data.id}`);
    expect(gone.status).toBe(404);
    expect(await projectDAO.findById(data.id)).toBeUndefined();
    // A repeat is still 200.
    expect(
      (await apiRequest("DELETE", `/api/projects/${data.id}`)).status,
    ).toBe(200);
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

  it("clears an app's cached key that a push re-filled during its delete", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Del" })
    ).json()) as { id: string };
    const app = (await (
      await apiRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "a",
        platform: "backend",
      })
    ).json()) as AppResponse;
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
    // The copy comes at once; the job copies its apps.
    const copiedApps = await waitFor(
      async () =>
        (await (
          await apiRequest("GET", `/api/projects/${copyData.id}/apps`)
        ).json()) as AppResponse[],
      (apps) => apps.length === 1,
    );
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
      appCount: 1,
      events24h: 1,
    });
    const page = await apiRequest(
      "GET",
      `/api/projects/${projectData.id}/overview/apps`,
    );
    expect(await page.json()).toMatchObject({
      apps: [{ id: appData.id }],
      releases: [{ appId: appData.id, release: "1.2.0" }],
    });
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

  it("keeps an app when its delete cannot be queued", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Unpurged" })
    ).json()) as { id: string };
    const app = (await (
      await apiRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "kept",
        platform: "backend",
      })
    ).json()) as AppResponse;
    // Only the app delete job fails: other in-process publishes must go
    // through.
    const publish = natsStream.publish.bind(natsStream);
    const spy = spyOn(natsStream, "publish").mockImplementation(
      (subject, ...rest) =>
        subject === TOPICS.APP_DELETE
          ? Promise.reject(new Error("NATS down"))
          : publish(subject, ...rest),
    );
    try {
      expect(
        (await apiRequest("DELETE", `/api/apps/${app.id}?purge=true`)).status,
      ).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect((await apiRequest("GET", `/api/apps/${app.id}`)).status).toBe(200);
  });

  it("keeps a project whose delete job cannot be queued", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Unqueued" })
    ).json()) as { id: string };
    const app = (await (
      await apiRequest("POST", `/api/projects/${project.id}/apps`, {
        name: "left",
        platform: "backend",
      })
    ).json()) as AppResponse;
    const publish = natsStream.publish.bind(natsStream);
    const spy = spyOn(natsStream, "publish").mockImplementation(
      (subject, ...rest) =>
        subject === TOPICS.PROJECT_DELETE
          ? Promise.reject(new Error("NATS down"))
          : publish(subject, ...rest),
    );
    try {
      expect(
        (await apiRequest("DELETE", `/api/projects/${project.id}`)).status,
      ).toBe(500);
    } finally {
      spy.mockRestore();
    }
    // The delete rolled back: the project and its app are still reached.
    expect(
      (await apiRequest("GET", `/api/projects/${project.id}`)).status,
    ).toBe(200);
    expect((await apiRequest("GET", `/api/apps/${app.id}`)).status).toBe(200);
    // A repeat queues its own job, which deletes the app.
    expect(
      (await apiRequest("DELETE", `/api/projects/${project.id}`)).status,
    ).toBe(200);
    expect(
      await waitFor(
        () => appDAO.findById(app.id),
        (row) => row === undefined,
      ),
    ).toBeUndefined();
  });

  it("drops a delete job whose project is still there", async () => {
    const project = await projectDAO.create({ name: `Kept-${uniq()}` });
    const app = (await appDAO.create({
      projectId: project.id,
      name: "kept",
      platform: "service",
    }))!;
    // As a job queued by a delete that rolled back.
    await natsStream.publish(
      TOPICS.PROJECT_DELETE,
      JSON.stringify({ projectId: project.id, purge: false }),
    );
    // The job takes one message at a time: once a later delete is done,
    // the first was handled.
    const later = await projectDAO.create({ name: `Later-${uniq()}` });
    const laterApp = (await appDAO.create({
      projectId: later.id,
      name: "later",
      platform: "service",
    }))!;
    expect(
      (await apiRequest("DELETE", `/api/projects/${later.id}`)).status,
    ).toBe(200);
    expect(
      await waitFor(
        () => appDAO.findById(laterApp.id),
        (row) => row === undefined,
      ),
    ).toBeUndefined();
    expect(await appDAO.findById(app.id)).toBeDefined();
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
    await appDAO.delete(app.id);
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
    spyOn(eventsDAO, "projectEvents").mockRejectedValueOnce(new Error("down"));
    const overview = await apiRequest(
      "GET",
      `/api/projects/${project.id}/overview`,
    );
    expect(overview.status).toBe(200);
    expect(await overview.json()).toMatchObject({
      flags: 0,
      appCount: 0,
      events24h: 0,
    });
    await appDAO.create({ projectId: project.id, name: "a", platform: "frontend" });
    spyOn(eventsDAO, "appReleases").mockRejectedValueOnce(new Error("down"));
    const page = await apiRequest(
      "GET",
      `/api/projects/${project.id}/overview/apps`,
    );
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({
      apps: [{ name: "a" }],
      releases: [],
    });
  });

  it("stops counting open issues at 1000", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Noisy" })
    ).json()) as { id: string };
    const app = (await appDAO.create({
      projectId: project.id,
      name: "a",
      platform: "backend",
    }))!;
    const lastSeen = new Date().toISOString();
    await db.insert(issues).values(
      Array.from({ length: 1001 }, (_, i) => ({
        appId: app.id,
        fingerprint: String(i),
        lastSeen,
      })),
    );
    expect(
      await (await apiRequest("GET", `/api/projects/${project.id}/overview`)).json(),
    ).toMatchObject({ openIssues: 1000 });
    expect(
      await (
        await apiRequest("GET", `/api/projects/${project.id}/overview/apps`)
      ).json(),
    ).toMatchObject({ apps: [{ id: app.id, openIssues: 1000 }] });
    const card = (
      (await (
        await apiRequest("GET", "/api/projects/overview?limit=200")
      ).json()) as { projects: { id: string }[] }
    ).projects.find(({ id }) => id === project.id);
    expect(card).toMatchObject({ openIssues: 1000 });
  });

  it("counts a project's apps, flags and open issues", async () => {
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
    spyOn(eventsDAO, "projectEvents").mockResolvedValueOnce([
      { projectId: project.id, events24h: 5 },
    ]);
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
      appCount: 1,
      openIssues: 2,
      flags: 1,
      events24h: 5,
    });
    const releases = [{ appId: app.id, release: "1.0" }];
    const releasesOf = spyOn(eventsDAO, "appReleases").mockResolvedValueOnce(
      releases,
    );
    expect(
      await (
        await apiRequest("GET", `/api/projects/${project.id}/overview/apps`)
      ).json(),
    ).toEqual({
      apps: [{ id: app.id, name: "a", platform: "backend", openIssues: 2 }],
      releases,
    });
    // Read for the page's apps only.
    expect(releasesOf.mock.lastCall).toEqual([project.id, [app.id]]);
    expect(
      (await apiRequest("GET", `/api/projects/${crypto.randomUUID()}/overview`))
        .status,
    ).toBe(404);

    const events = [
      { projectId: project.id, events24h: 5 },
      { projectId: other.id, events24h: 9 },
    ];
    const eventsOf = spyOn(eventsDAO, "projectEvents").mockResolvedValueOnce(
      events,
    );
    const overview = (await (
      await apiRequest("GET", "/api/projects/overview?limit=200")
    ).json()) as { projects: Record<string, unknown>[]; events: unknown };
    // Read for the listed projects only.
    expect(eventsOf.mock.lastCall![0]).toEqual(
      overview.projects.map(({ id }) => id as string),
    );
    expect(overview.events).toEqual(events);
    expect(overview.projects.find(({ id }) => id === project.id)).toEqual({
      id: project.id,
      name: "Counted",
      description: "",
      updatedAt: expect.any(String),
      appCount: 1,
      openIssues: 2,
      apps: [{ id: app.id, name: "a" }],
      canWrite: true,
    });
  });

  it("lists any number of a project's apps a page at a time", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Many apps" })
    ).json()) as { id: string };
    await db.insert(apps).values(
      Array.from({ length: 250 }, (_, i) => ({
        projectId: project.id,
        name: `app-${i}`,
        platform: "service",
      })),
    );
    // No cap: the API still creates one more.
    expect(
      (
        await apiRequest("POST", `/api/projects/${project.id}/apps`, {
          name: "last",
          platform: "service",
        })
      ).status,
    ).toBe(200);
    const seen: string[] = [];
    let cursor = "";
    for (;;) {
      const { apps: page } = (await (
        await apiRequest(
          "GET",
          `/api/projects/${project.id}/overview/apps?limit=200${cursor && `&cursor=${cursor}`}`,
        )
      ).json()) as { apps: { id: string }[] };
      seen.push(...page.map(({ id }) => id));
      if (page.length < 200) break;
      cursor = page.at(-1)!.id;
    }
    expect(seen).toHaveLength(251);
    expect(seen).toEqual([...new Set(seen)].sort());
    expect(
      await (await apiRequest("GET", `/api/projects/${project.id}/overview`)).json(),
    ).toMatchObject({ appCount: 251 });
    const card = (
      (await (
        await apiRequest("GET", "/api/projects/overview?limit=200")
      ).json()) as { projects: { id: string; apps: { id: string }[] }[] }
    ).projects.find(({ id }) => id === project.id);
    // A card names the first 8 apps.
    expect(card).toMatchObject({ appCount: 251 });
    expect(card!.apps.map(({ id }) => id)).toEqual(seen.slice(0, 8));
  });

  it("deletes a deleted project's apps one at a time", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Overfull" })
    ).json()) as { id: string };
    await db.insert(apps).values(
      Array.from({ length: 30 }, (_, i) => ({
        projectId: project.id,
        name: `app-${i}`,
        platform: "service",
      })),
    );
    expect(
      (await apiRequest("DELETE", `/api/projects/${project.id}`)).status,
    ).toBe(200);
    expect(await projectDAO.findById(project.id)).toBeUndefined();
    expect(
      await waitFor(
        () => db.$count(apps, eq(apps.projectId, project.id)),
        (count) => count === 0,
      ),
    ).toBe(0);
  });

  it("deletes each app once across repeated deletes", async () => {
    // PGlite has one connection, so these run one after another: this checks
    // the results, not lock interplay (see projects.md).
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
      appDAO.delete(first!),
      appDAO.delete(first!),
      ...ids.slice(1).map((id) => appDAO.delete(id)),
    ]);
    // Each app is returned by exactly one of the deletes.
    expect(
      deleted
        .flat()
        .map(({ id }) => id)
        .sort(),
    ).toEqual([...ids].sort());
  });

  it("rejects an empty project patch (400)", async () => {
    const project = (await (
      await apiRequest("POST", "/api/projects", { name: "Unchanged" })
    ).json()) as { id: string };
    expect(
      (await apiRequest("PATCH", `/api/projects/${project.id}`, {})).status,
    ).toBe(400);
  });

  it("reads project events and app releases from ClickHouse", async () => {
    expect(await eventsDAO.projectEvents([])).toEqual([]);
    expect(
      await eventsDAO.projectEvents([crypto.randomUUID(), crypto.randomUUID()]),
    ).toEqual([]);
    expect(await eventsDAO.appReleases(crypto.randomUUID(), [])).toEqual([]);
    expect(
      await eventsDAO.appReleases(crypto.randomUUID(), [crypto.randomUUID()]),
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

describe("Project delete", () => {
  it("leaves a deleted project's apps dead until the job deletes them", async () => {
    const project = await projectDAO.create({ name: `Deleted-${uniq()}` });
    const app = (await appDAO.create({
      projectId: project.id,
      name: "a",
      platform: "frontend",
    }))!;
    const { token } = (await appSdkDAO.rotateToken(app.id))!;
    const tokenHash = Bun.SHA256.hash(token, "hex");
    await alertRuleDAO.create(
      {
        appId: app.id,
        name: "errors",
        trigger: "threshold",
        metric: "error_count",
        operator: ">",
        threshold: 1,
        windowSeconds: 60,
      },
      [],
    );
    expect(await appDAO.findByPublicKey(app.publicKey)).toBeDefined();
    expect(await appSdkDAO.findByTokenHash(tokenHash)).toBeDefined();
    expect(await alertRuleDAO.listEnabled(app.id, "threshold")).toHaveLength(1);

    // The row alone, as the route deletes it, without the job.
    await projectDAO.delete(project.id, async () => {});

    expect(await appDAO.findByPublicKey(app.publicKey)).toBeUndefined();
    expect(await appSdkDAO.findByTokenHash(tokenHash)).toBeUndefined();
    expect(await alertRuleDAO.listEnabled(app.id, "threshold")).toEqual([]);
    // No app is added to it, and a grant or rule naming it fails (409).
    expect(
      await appDAO.create({ projectId: project.id, name: "b", platform: "service" }),
    ).toBeUndefined();
    expect(
      (
        await apiRequest("POST", "/api/permissions/rules", {
          name: `deleted-${uniq()}`,
          group: `deleted-${uniq()}`,
          projectIds: [project.id],
        })
      ).status,
    ).toBe(409);
    expect(
      (await apiRequest("POST", `/api/projects/${project.id}/duplicate`, {}))
        .status,
    ).toBe(404);
    expect((await appDAO.delete(app.id)).map(({ id }) => id)).toEqual([app.id]);
  });

  it("deletes an app at once and its issues a page at a time", async () => {
    const project = await projectDAO.create({ name: `Issues-${uniq()}` });
    const app = (await appDAO.create({
      projectId: project.id,
      name: "a",
      platform: "service",
    }))!;
    await db.insert(issues).values(
      Array.from({ length: 1500 }, (_, i) => ({
        appId: app.id,
        fingerprint: `f${i}`,
        lastSeen: new Date().toISOString(),
      })),
    );
    // The pages, as the job runs them.
    expect(await appDAO.deleteIssues(app.id)).toHaveLength(1000);
    expect(await appDAO.deleteIssues(app.id)).toHaveLength(500);
    expect(await appDAO.deleteIssues(app.id)).toHaveLength(0);

    // The route deletes the app at once; its job deletes the issues.
    await issueDAO.insert({
      appId: app.id,
      fingerprint: "late",
      firstRelease: null,
      receivedAt: new Date().toISOString(),
    });
    expect((await apiRequest("DELETE", `/api/apps/${app.id}`)).status).toBe(200);
    expect((await apiRequest("GET", `/api/apps/${app.id}`)).status).toBe(404);
    expect(
      await waitFor(
        () => db.$count(issues, eq(issues.appId, app.id)),
        (count) => count === 0,
      ),
    ).toBe(0);
    // A deleted app gets no issue.
    expect(
      await issueDAO.insert({
        appId: app.id,
        fingerprint: "after",
        firstRelease: null,
        receivedAt: new Date().toISOString(),
      }),
    ).toBeUndefined();
  });

  it("deletes an app's source maps and their bodies in its job", async () => {
    const project = await projectDAO.create({ name: `Maps-${uniq()}` });
    const app = (await appDAO.create({
      projectId: project.id,
      name: "a",
      platform: "frontend",
    }))!;
    await appSdkDAO.rotateToken(app.id);
    await storeSourceMaps(app.id, [
      { release: "1", dist: null, filename: "a.js.map", debugId: null, body: "{}" },
    ]);
    const [map] = await sourceMapDAO.find(app.id, "1", []);
    const body = objectStore().file(`sourcemaps/${app.id}/${map!.checksum}`);
    expect(await body.exists()).toBe(true);

    expect((await apiRequest("DELETE", `/api/apps/${app.id}`)).status).toBe(200);
    expect(
      await waitFor(
        () => body.exists(),
        (exists) => !exists,
      ),
    ).toBe(false);
    expect(await sourceMapDAO.find(app.id, "1", [])).toEqual([]);
    // A deleted app takes no map.
    await storeSourceMaps(app.id, [
      { release: "2", dist: null, filename: "a.js.map", debugId: null, body: "{}" },
    ]);
    expect(await sourceMapDAO.find(app.id, "2", [])).toEqual([]);
    expect(await body.exists()).toBe(false);
  });

  it("copies a duplicated project's apps a page at a time, once each", async () => {
    const source = await projectDAO.create({ name: `Wide-${uniq()}` });
    const sourceApps = await db
      .insert(apps)
      .values(
        Array.from({ length: 450 }, (_, i) => ({
          projectId: source.id,
          name: `a${i}`,
          platform: "service" as const,
        })),
      )
      .returning({ id: apps.id });
    // The copy alone, as the route creates it, without the job.
    const copy = (await projectDAO.duplicate(source.id, {}))!;
    const copyAll = async () => {
      let pages = 0;
      for (
        let after = await projectDAO.copyApps(source.id, copy.id);
        after;
        after = await projectDAO.copyApps(source.id, copy.id, after)
      )
        pages += 1;
      return pages;
    };
    expect(await copyAll()).toBe(3);
    const hex = (id: string) => id.replaceAll("-", "");
    const copies = await db
      .select({ id: apps.id })
      .from(apps)
      .where(eq(apps.projectId, copy.id));
    // Each copy is its source app with the duplication's timestamp.
    expect(copies.map(({ id }) => hex(id).slice(12)).sort()).toEqual(
      sourceApps.map(({ id }) => hex(id).slice(12)).sort(),
    );
    expect(
      new Set(copies.map(({ id }) => hex(id).slice(0, 12))),
    ).toEqual(new Set([hex(copy.id).slice(0, 12)]));
    // A redelivered job starts over and copies nothing twice.
    expect(await copyAll()).toBe(3);
    expect(await db.$count(apps, eq(apps.projectId, copy.id))).toBe(450);
    // A deleted copy stops the job.
    await projectDAO.delete(copy.id, async () => {});
    expect(await projectDAO.copyApps(source.id, copy.id)).toBeUndefined();
  });
});
