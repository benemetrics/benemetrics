import { describe, expect, it, spyOn } from "bun:test";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { scopeDAO } from "db/dao/permissions/scope";
import * as cache from "../cache";
import { natsStream, TOPICS } from "../nats";
import { eventsDAO } from "clickhouse";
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

    const response = await call("GET", `/api/projects?limit=5&cursor=${projectId}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ ...project, canWrite: true }]);
    expect(page).toHaveBeenCalledWith("ana", ["Ops"], {
      limit: 5,
      cursor: projectId,
    });
    expect(list).toHaveBeenCalledWith(scope);
  });

  it("answers 401 without a user", async () => {
    expect((await call("GET", "/api/projects")).status).toBe(401);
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

    const added = await call("POST", `/api/projects/${projectId}/apps`, {
      name: " web ",
      platform: "frontend",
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
    const publish = spyOn(natsStream, "publish").mockResolvedValue(
      {} as never,
    );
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
    const publish = spyOn(natsStream, "publish").mockResolvedValue(
      {} as never,
    );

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
