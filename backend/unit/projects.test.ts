import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { jobDAO } from "db/dao/jobs";
import { scopeDAO } from "db/dao/permissions/scope";
import * as cache from "../cache";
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

  it("answers 401 without a user or with a non-Bearer scheme, a project out of reach with 404 and its delete with 200, caches the access per user and project, and refuses a change without write access (403)", async () => {
    {
      expect((await call("GET", "/api/projects")).status).toBe(401);
      const basic = await api.handle(
        new Request("http://unit/api/projects", {
          headers: { authorization: "Basic abc" },
        }),
      );
      expect(basic.status).toBe(401);
      expect(await basic.json()).toEqual({ error: "Unauthorized" });
    }
    {
      mock.clearAllMocks();
      signIn();
      spyOn(scopeDAO, "check").mockResolvedValue(undefined);
      const findById = spyOn(projectDAO, "findById");

      expect((await call("GET", `/api/projects/${projectId}`)).status).toBe(404);
      expect(
        (await call("DELETE", `/api/projects/${projectId}/channels/${projectId}`))
          .status,
      ).toBe(200);
      expect(findById).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn({ id: "ana" });
      reach(false);
      const counted = { ...project, appCount: 2, openIssues: 1, flags: 0 };
      spyOn(projectDAO, "findById").mockResolvedValue(counted);
      const cached = spyOn(cache, "cached");

      const response = await call("GET", `/api/projects/${projectId}`);

      expect(await response.json()).toEqual({ ...counted, canWrite: false });
      expect(cached.mock.calls[0]![0]).toBe(cache.keys.scopes);
      expect(Object.keys(cached.mock.calls[0]![1])).toEqual([`ana:${projectId}`]);
    }
    {
      mock.clearAllMocks();
      signIn();
      reach(false);
      const update = spyOn(projectDAO, "update");

      const response = await call("PATCH", `/api/projects/${projectId}`, {
        name: "New",
      });

      expect(response.status).toBe(403);
      expect(update).not.toHaveBeenCalled();
    }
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

  it("lists a project's apps a page at a time, 404 out of reach, rejects a malformed cursor, patch or app (400), and answers 404 when the project is gone after the access check", async () => {
    {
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
      await call("GET", `/api/projects/${projectId}/apps?platform=ai`);
      expect(list).toHaveBeenLastCalledWith(projectId, { platform: "ai" });
      expect(
        (await call("GET", `/api/projects/${projectId}/apps?platform=cobol`)).status,
      ).toBe(400);
      spyOn(scopeDAO, "check").mockResolvedValue(undefined);
      expect((await call("GET", `/api/projects/${projectId}/apps`)).status).toBe(
        404,
      );
    }
    {
      mock.clearAllMocks();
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
    }
    {
      mock.clearAllMocks();
      signIn();
      reach(true);
      spyOn(projectDAO, "update").mockResolvedValue(undefined);
      spyOn(projectDAO, "findById").mockResolvedValue(undefined);

      expect(
        (await call("PATCH", `/api/projects/${projectId}`, { name: "x" })).status,
      ).toBe(404);
      expect((await call("GET", `/api/projects/${projectId}`)).status).toBe(404);
    }
  });

  it("counts the project's events since a given time and reads a copy's duplication progress, 404 once done", async () => {
    {
      signIn();
      reach(false);
      const count = spyOn(eventsDAO, "countProjectEvents").mockResolvedValue({
        count: 5,
      });
      const events = (query: string) =>
        call("GET", `/api/projects/${projectId}/events/count${query}`);

      const day = new Date(Date.now() - 86_400_000).toISOString();
      const response = await events(`?since=${day}`);
      expect(await response.json()).toEqual({ count: 5 });
      expect(count).toHaveBeenCalledWith(projectId, day);
      count.mockClear();
      for (const query of ["", "?since=yesterday"])
        expect((await events(query)).status).toBe(400);
      expect(count).not.toHaveBeenCalled();

      // A ClickHouse failure is the status, not an empty count.
      count.mockRejectedValue(new Error("down"));
      expect((await events(`?since=${day}`)).status).toBe(500);
    }
    {
      mock.clearAllMocks();
      signIn();
      reach(false);
      const duplication = spyOn(projectDAO, "duplication").mockResolvedValue({
        copied: 120,
        remaining: 360,
      });
      const read = () =>
        call("GET", `/api/projects/${projectId}/duplication`);

      expect(await (await read()).json()).toEqual({ copied: 120, remaining: 360 });
      expect(duplication).toHaveBeenCalledWith(projectId);
      duplication.mockResolvedValue(undefined);
      expect((await read()).status).toBe(404);
    }
  });

  it("reads the latest releases of up to 200 listed apps", async () => {
    signIn();
    reach(false);
    const releases = [{ appId: projectId, release: "1.0", sessionCount: 0, crashedSessionCount: 0, trend: [] }];
    const appReleases = spyOn(eventsDAO, "appReleases").mockResolvedValue(
      releases,
    );
    const read = (ids: string[]) =>
      call(
        "GET",
        `/api/projects/${projectId}/releases?${ids.map((id) => `appIds=${id}`).join("&")}`,
      );

    expect(await (await read([projectId])).json()).toEqual(releases);
    expect(appReleases).toHaveBeenCalledWith(projectId, [projectId]);
    const other = "0190f5a0-0000-7000-8000-000000000002";
    const cached = spyOn(cache, "cached");
    cached.mockClear();
    await read([projectId, other]);
    expect(cached.mock.calls.map(([root]) => root).filter((root) => root.startsWith("releases:"))).toEqual([
      `releases:${projectId}:${projectId}`,
      `releases:${projectId}:${other}`,
    ]);
    expect(appReleases).toHaveBeenCalledWith(projectId, [other]);
    appReleases.mockClear();
    for (const ids of [[], ["x"], Array.from({ length: 201 }, () => other)])
      expect((await read(ids)).status).toBe(400);
    expect(appReleases).not.toHaveBeenCalled();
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

  it("deletes a project, its purge due in an hour if asked, forgetting nothing when it finds none or fails (500)", async () => {
    {
      signIn({ groups: ["admin"] });
      const remove = spyOn(projectDAO, "delete").mockResolvedValue({
        id: projectId,
      });
      const forget = spyOn(cache, "forget");

      expect(
        (await call("DELETE", `/api/projects/${projectId}?purge=true`)).status,
      ).toBe(200);
      expect(remove).toHaveBeenCalledWith(projectId, 3_600_000);
      expect(forget).toHaveBeenCalledWith(cache.keys.scopes);

      expect((await call("DELETE", `/api/projects/${projectId}`)).status).toBe(
        200,
      );
      expect(remove).toHaveBeenLastCalledWith(projectId, undefined);
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      spyOn(projectDAO, "delete").mockResolvedValue(undefined);
      const forget = spyOn(cache, "forget");

      expect((await call("DELETE", `/api/projects/${projectId}`)).status).toBe(
        200,
      );
      expect(forget).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      spyOn(projectDAO, "delete").mockRejectedValue(new Error("down"));
      const forget = spyOn(cache, "forget");

      expect((await call("DELETE", `/api/projects/${projectId}`)).status).toBe(
        500,
      );
      expect(forget).not.toHaveBeenCalled();
    }
  });

  it("duplicates a project and answers 404 for a missing source", async () => {
    {
      signIn({ groups: ["admin"] });
      const copy = { ...project, id: "0190f5a0-0000-7000-8000-000000000002" };
      const duplicate = spyOn(projectDAO, "duplicate").mockResolvedValue(copy);

      const response = await call(
        "POST",
        `/api/projects/${projectId}/duplicate`,
        { name: "Shop 2" },
      );

      expect(await response.json()).toEqual(copy);
      expect(duplicate).toHaveBeenCalledWith(projectId, { name: "Shop 2" });
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      spyOn(projectDAO, "duplicate").mockResolvedValue(undefined);

      expect(
        (await call("POST", `/api/projects/${projectId}/duplicate`, {})).status,
      ).toBe(404);
    }
  });
});

describe("admin job routes", () => {
  it("lists the failing jobs a page at a time, to admins only", async () => {
    signIn({ groups: ["admin"] });
    const jobs = [
      {
        id: projectId,
        name: "app.purge" as const,
        payload: { projectId },
        attempts: 4,
        runAfter: "2026-12-10T00:00:00.000Z",
        lastError: "ClickHouse down",
      },
    ];
    const list = spyOn(jobDAO, "listFailing").mockResolvedValue(jobs);

    const response = await call("GET", `/api/jobs?limit=5&cursor=${projectId}`);
    expect(await response.json()).toEqual(jobs);
    expect(list).toHaveBeenCalledWith({ limit: 5, cursor: projectId });

    list.mockClear();
    signIn({ groups: ["ops"] });
    expect((await call("GET", "/api/jobs")).status).toBe(403);
    expect(list).not.toHaveBeenCalled();
  });
});
