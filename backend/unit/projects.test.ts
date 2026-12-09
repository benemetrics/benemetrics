import { describe, expect, it, spyOn } from "bun:test";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { scopeDAO } from "db/dao/permissions/scope";
import * as cache from "../cache";
import { natsStream, TOPICS } from "../nats";
import { eventsDAO } from "clickhouse";
import { api } from "../api";
import { call, signIn } from "./helpers";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const project = {
  id: projectId,
  name: "Shop",
  description: "",
  updatedAt: "2026-12-09T00:00:00.000Z",
};
const reach = (writable: boolean) =>
  spyOn(scopeDAO, "check").mockResolvedValue({ writable });

describe("project routes", () => {
  it("lists a page of the user's scope", async () => {
    signIn({ id: "ana", groups: ["Ops"] });
    const scope = {} as ReturnType<typeof scopeDAO.page>;
    const page = spyOn(scopeDAO, "page").mockReturnValue(scope);
    const list = spyOn(projectDAO, "list").mockResolvedValue([
      { ...project, canWrite: true },
    ] as never);

    const response = await call(
      "GET",
      `/api/projects?limit=5&cursor=${projectId}`,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ ...project, canWrite: true }]);
    expect(page).toHaveBeenCalledWith("ana", ["Ops"], {
      limit: 5,
      cursor: projectId,
    });
    expect(list).toHaveBeenCalledWith(scope);
  });

  it("answers 401 without a user or with a non-Bearer scheme", async () => {
    expect((await call("GET", "/api/projects")).status).toBe(401);
    const basic = await api.handle(
      new Request("http://unit/api/projects", {
        headers: { authorization: "Basic abc" },
      }),
    );
    expect(basic.status).toBe(401);
    expect(await basic.json()).toEqual({ error: "Unauthorized" });
  });

  it("answers a project out of reach with 404, and its delete with 200", async () => {
    signIn();
    spyOn(scopeDAO, "check").mockResolvedValue(undefined);
    const findById = spyOn(projectDAO, "findById");

    expect((await call("GET", `/api/projects/${projectId}`)).status).toBe(404);
    expect(
      (await call("DELETE", `/api/projects/${projectId}/channels/${projectId}`))
        .status,
    ).toBe(200);
    expect(findById).not.toHaveBeenCalled();
  });

  it("caches the access per user and project", async () => {
    signIn({ id: "ana" });
    reach(false);
    spyOn(projectDAO, "findById").mockResolvedValue(project);
    const cached = spyOn(cache, "cached");

    const response = await call("GET", `/api/projects/${projectId}`);

    expect(await response.json()).toEqual({ ...project, canWrite: false });
    expect(cached.mock.calls[0]![0]).toBe(cache.keys.scopes);
    expect(Object.keys(cached.mock.calls[0]![1])).toEqual([`ana:${projectId}`]);
  });

  it("refuses a change without write access (403)", async () => {
    signIn();
    reach(false);
    const update = spyOn(projectDAO, "update");

    const response = await call("PATCH", `/api/projects/${projectId}`, {
      name: "New",
    });

    expect(response.status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it("adds an app, or answers 404 once the project is gone", async () => {
    signIn();
    reach(true);
    const app = { id: projectId, name: "web", platform: "frontend" };
    const create = spyOn(appDAO, "create").mockResolvedValue(app as never);

    // Undeclared keys are dropped: the path names the project, the server
    // mints the key.
    const added = await call("POST", `/api/projects/${projectId}/apps`, {
      name: " web ",
      platform: "frontend",
      projectId: crypto.randomUUID(),
      publicKey: "f".repeat(32),
    });
    expect(added.status).toBe(200);
    expect(create).toHaveBeenCalledWith({
      projectId,
      name: "web",
      platform: "frontend",
    });

    create.mockResolvedValue(undefined);
    expect(
      (
        await call("POST", `/api/projects/${projectId}/apps`, {
          name: "web",
          platform: "frontend",
        })
      ).status,
    ).toBe(404);
  });

  it("lists a project's apps a page at a time, 404 out of reach", async () => {
    signIn();
    reach(false);
    const list = spyOn(appDAO, "listByProject").mockResolvedValue([]);

    const response = await call(
      "GET",
      `/api/projects/${projectId}/apps?limit=1&cursor=${projectId}`,
    );
    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(projectId, {
      limit: 1,
      cursor: projectId,
    });
    spyOn(scopeDAO, "check").mockResolvedValue(undefined);
    expect((await call("GET", `/api/projects/${projectId}/apps`)).status).toBe(
      404,
    );
  });

  it("rejects a malformed cursor, patch or app (400)", async () => {
    signIn();
    reach(true);
    const create = spyOn(appDAO, "create");
    spyOn(projectDAO, "update").mockRejectedValue(
      new Error("No values to set"),
    );

    expect((await call("GET", "/api/projects?cursor=not-a-uuid")).status).toBe(
      400,
    );
    for (const body of [{}, { description: "d".repeat(1001) }])
      expect(
        (await call("PATCH", `/api/projects/${projectId}`, body)).status,
      ).toBe(400);
    for (const body of [
      { name: "web" },
      { name: "web", platform: "javascript" },
    ])
      expect(
        (await call("POST", `/api/projects/${projectId}/apps`, body)).status,
      ).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("answers 404 when the project is gone after the access check", async () => {
    signIn();
    reach(true);
    spyOn(projectDAO, "update").mockResolvedValue(undefined);
    spyOn(projectDAO, "overview").mockResolvedValue(undefined);
    spyOn(eventsDAO, "projectEvents").mockResolvedValue([]);

    expect(
      (await call("PATCH", `/api/projects/${projectId}`, { name: "x" })).status,
    ).toBe(404);
    expect(
      (await call("GET", `/api/projects/${projectId}/overview`)).status,
    ).toBe(404);
  });

  it("reads the releases of the page's apps only, none when ClickHouse fails", async () => {
    signIn();
    reach(true);
    const apps = [
      { id: projectId, name: "a", platform: "backend", openIssues: 2 },
    ];
    const overviews = spyOn(appDAO, "overviews").mockResolvedValue(apps);
    const releases = [{ appId: projectId, release: "1.0" }];
    const appReleases = spyOn(eventsDAO, "appReleases").mockResolvedValue(
      releases,
    );
    const page = () =>
      call("GET", `/api/projects/${projectId}/overview/apps?limit=20`);

    expect(await (await page()).json()).toEqual({ apps, releases });
    expect(overviews).toHaveBeenCalledWith(projectId, { limit: 20 });
    expect(appReleases).toHaveBeenCalledWith(projectId, [projectId]);
    appReleases.mockRejectedValue(new Error("down"));
    expect(await (await page()).json()).toEqual({ apps, releases: [] });
  });

  it("reads the events of the listed projects only, none when ClickHouse fails", async () => {
    signIn();
    spyOn(scopeDAO, "page").mockReturnValue(
      {} as ReturnType<typeof scopeDAO.page>,
    );
    const projects = [{ ...project, appCount: 1, openIssues: 0, apps: [] }];
    spyOn(projectDAO, "overviews").mockResolvedValue(projects as never);
    const events = [{ projectId, events24h: 5 }];
    const projectEvents = spyOn(eventsDAO, "projectEvents").mockResolvedValue(
      events,
    );
    const list = () => call("GET", "/api/projects/overview");

    expect(await (await list()).json()).toEqual({ projects, events });
    expect(projectEvents).toHaveBeenCalledWith([projectId]);
    projectEvents.mockRejectedValue(new Error("down"));
    expect(await (await list()).json()).toEqual({ projects, events: [] });
  });

  it("serves the overview with 0 events when ClickHouse fails", async () => {
    signIn();
    reach(true);
    spyOn(projectDAO, "overview").mockResolvedValue({
      ...project,
      appCount: 2,
      openIssues: 1,
      flags: 0,
    });
    spyOn(eventsDAO, "projectEvents").mockRejectedValue(new Error("down"));

    const response = await call("GET", `/api/projects/${projectId}/overview`);

    expect(await response.json()).toMatchObject({
      appCount: 2,
      canWrite: true,
      events24h: 0,
    });
  });
});

describe("admin project routes", () => {
  it("creates a project, refusing a missing name or long description (400)", async () => {
    signIn({ groups: ["admin"] });
    const create = spyOn(projectDAO, "create").mockResolvedValue(project);

    expect(
      await (
        await call("POST", "/api/projects", {
          name: " Shop ",
          description: "d".repeat(1000),
        })
      ).json(),
    ).toEqual(project);
    expect(create).toHaveBeenCalledWith({
      name: "Shop",
      description: "d".repeat(1000),
    });
    for (const body of [{}, { name: "Shop", description: "d".repeat(1001) }])
      expect((await call("POST", "/api/projects", body)).status).toBe(400);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("creates nothing without a user (401)", async () => {
    const create = spyOn(projectDAO, "create");

    expect((await call("POST", "/api/projects", { name: "x" })).status).toBe(
      401,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses anyone outside the admin group (403)", async () => {
    signIn({ groups: ["ops"] });
    const remove = spyOn(projectDAO, "delete");

    expect((await call("DELETE", `/api/projects/${projectId}`)).status).toBe(
      403,
    );
    expect(remove).not.toHaveBeenCalled();
  });

  it("deletes a project and queues its job inside the transaction", async () => {
    signIn({ groups: ["admin"] });
    const remove = spyOn(projectDAO, "delete").mockImplementation(
      async (_id, queue) => void (await queue()),
    );
    const publish = spyOn(natsStream, "publish").mockResolvedValue({} as never);
    const forget = spyOn(cache, "forget");

    const response = await call(
      "DELETE",
      `/api/projects/${projectId}?purge=true`,
    );

    expect(response.status).toBe(200);
    expect(remove.mock.calls[0]![0]).toBe(projectId);
    // No message id: a repeat after a rollback queues its own job.
    expect(publish).toHaveBeenCalledWith(
      TOPICS.PROJECT_DELETE,
      JSON.stringify({ projectId, purge: true }),
    );
    expect(forget).toHaveBeenCalledWith(cache.keys.scopes);
  });

  it("answers 500 and forgets nothing when the job cannot be queued", async () => {
    signIn({ groups: ["admin"] });
    spyOn(projectDAO, "delete").mockImplementation(
      async (_id, queue) => void (await queue()),
    );
    spyOn(natsStream, "publish").mockRejectedValue(new Error("NATS down"));
    const forget = spyOn(cache, "forget");

    expect((await call("DELETE", `/api/projects/${projectId}`)).status).toBe(
      500,
    );
    expect(forget).not.toHaveBeenCalled();
  });

  it("duplicates a project and queues the copy of its apps", async () => {
    signIn({ groups: ["admin"] });
    const copy = { ...project, id: "0190f5a0-0000-7000-8000-000000000002" };
    const duplicate = spyOn(projectDAO, "duplicate").mockResolvedValue(copy);
    const publish = spyOn(natsStream, "publish").mockResolvedValue({} as never);

    const response = await call(
      "POST",
      `/api/projects/${projectId}/duplicate`,
      { name: "Shop 2" },
    );

    expect(await response.json()).toEqual(copy);
    expect(duplicate).toHaveBeenCalledWith(projectId, { name: "Shop 2" });
    expect(publish).toHaveBeenCalledWith(
      TOPICS.PROJECT_DUPLICATE,
      JSON.stringify({ sourceId: projectId, projectId: copy.id }),
      { msgID: `project-duplicate:${copy.id}` },
    );
  });

  it("answers 404 for a missing source, queueing nothing", async () => {
    signIn({ groups: ["admin"] });
    spyOn(projectDAO, "duplicate").mockResolvedValue(undefined);
    const publish = spyOn(natsStream, "publish");

    expect(
      (await call("POST", `/api/projects/${projectId}/duplicate`, {})).status,
    ).toBe(404);
    expect(publish).not.toHaveBeenCalled();
  });
});
