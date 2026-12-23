import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import * as cache from "../cache";
import { call, signIn } from "./helpers";

const projectA = "0190f5a0-0000-7000-8000-000000000001";
const projectB = "0190f5a0-0000-7000-8000-000000000002";
const id = "0190f5a0-0000-7000-8000-00000000000e";
const rule = {
  id,
  name: "Team",
  group: "team",
  isEnabled: false,
  canWrite: false,
  updatedAt: "2026-12-09T00:00:00.000Z",
};
const grant = {
  id,
  identityId: "ana",
  label: null,
  isEnabled: false,
  canWrite: false,
  updatedAt: "2026-12-09T00:00:00.000Z",
};
// A unique violation as Bun SQL reports it.
const uniqueViolation = Object.assign(new Error("duplicate key"), {
  errno: "23505",
  constraint: "permission_rules_name_unique",
});
const foreignKeyViolation = Object.assign(new Error("violates"), {
  errno: "23503",
  constraint: "permission_rules_projects_project_id_fkey",
});

function admin() {
  signIn({ groups: ["admin"] });
  return spyOn(cache, "forget");
}

describe("permission rule routes", () => {
  it("creates a rule from a trimmed body, the group defaulting to the name, then retires the scopes, refusing a blank name or invalid scope (400), and a taken name or missing project (409)", async () => {
    {
      const forget = admin();
      const create = spyOn(permissionRuleDAO, "create").mockResolvedValue({
        ...rule,
        projectIds: [],
      });

      const response = await call("POST", "/api/permissions/rules", {
        name: "  Team Alpha  ",
        projectIds: [`  ${projectA}  `, projectA.toUpperCase(), projectB],
      });
      expect(response.status).toBe(200);
      expect(create).toHaveBeenCalledWith({
        name: "Team Alpha",
        group: "Team Alpha",
        projectIds: [projectA, projectB],
      });
      expect(forget).toHaveBeenCalledWith(cache.keys.scopes);

      await call("POST", "/api/permissions/rules", {
        name: "Beta",
        group: "  TEAM-BETA  ",
        isEnabled: true,
        canWrite: true,
      });
      expect(create).toHaveBeenLastCalledWith({
        name: "Beta",
        group: "TEAM-BETA",
        isEnabled: true,
        canWrite: true,
      });
    }
    {
      mock.clearAllMocks();
      admin();
      const create = spyOn(permissionRuleDAO, "create");
      for (const body of [
        { name: "" },
        { name: "  " },
        { name: "x", projectIds: ["not-a-uuid"] },
        { name: "x", projectIds: [""] },
        { name: "x", projectIds: ["x".repeat(129)] },
        {
          name: "x",
          projectIds: Array.from({ length: 101 }, () => crypto.randomUUID()),
        },
      ])
        expect((await call("POST", "/api/permissions/rules", body)).status).toBe(
          400,
        );
      expect(create).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      admin();
      const create = spyOn(permissionRuleDAO, "create").mockRejectedValue(
        uniqueViolation,
      );
      const update = spyOn(permissionRuleDAO, "update").mockRejectedValue(
        uniqueViolation,
      );

      const taken = await call("POST", "/api/permissions/rules", { name: "dup" });
      expect(taken.status).toBe(409);
      expect(((await taken.json()) as { error: string }).error).toContain(
        "already exists",
      );
      expect(
        (await call("PATCH", `/api/permissions/rules/${id}`, { name: "dup" }))
          .status,
      ).toBe(409);
      expect(update).toHaveBeenCalled();
      create.mockRejectedValue(foreignKeyViolation);
      expect(
        (
          await call("POST", "/api/permissions/rules", {
            name: "missing",
            projectIds: [projectA],
          })
        ).status,
      ).toBe(409);
    }
  });

  it("patches a rule's fields and link changes, deletes a rule gone or not with 200, and reads a rule, 404 when unknown, paging its links", async () => {
    {
      const forget = admin();
      const update = spyOn(permissionRuleDAO, "update").mockResolvedValue(rule);

      const response = await call("PATCH", `/api/permissions/rules/${id}`, {
        name: "  Renamed  ",
        addProjectIds: [projectB, ` ${projectB} `],
        removeProjectIds: [projectA],
        isEnabled: true,
      });
      expect(response.status).toBe(200);
      expect(update).toHaveBeenCalledWith(id, {
        name: "Renamed",
        addProjectIds: [projectB],
        removeProjectIds: [projectA],
        isEnabled: true,
      });
      expect(forget).toHaveBeenCalledWith(cache.keys.scopes);

      update.mockResolvedValue(undefined);
      expect(
        (await call("PATCH", `/api/permissions/rules/${id}`, { name: "x" }))
          .status,
      ).toBe(200);
    }
    {
      mock.clearAllMocks();
      const forget = admin();
      const remove = spyOn(permissionRuleDAO, "delete").mockResolvedValue(
        undefined as never,
      );

      const response = await call("DELETE", `/api/permissions/rules/${id}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("");
      expect(remove).toHaveBeenCalledWith(id);
      expect(forget).toHaveBeenCalledWith(cache.keys.scopes);
    }
    {
      mock.clearAllMocks();
      admin();
      const find = spyOn(permissionRuleDAO, "findById").mockResolvedValue({
        ...rule,
        projectCount: 0,
        projects: [],
      });
      const projects = spyOn(permissionRuleDAO, "projects").mockResolvedValue([]);
      const list = spyOn(permissionRuleDAO, "list").mockResolvedValue([]);

      expect((await call("GET", `/api/permissions/rules/${id}`)).status).toBe(
        200,
      );
      find.mockResolvedValue(undefined);
      expect((await call("GET", `/api/permissions/rules/${id}`)).status).toBe(
        404,
      );
      await call(
        "GET",
        `/api/permissions/rules/${id}/projects?limit=6&cursor=${projectA}`,
      );
      expect(projects).toHaveBeenCalledWith(id, { limit: 6, cursor: projectA });
      await call("GET", `/api/permissions/rules?limit=1&cursor=${id}`);
      expect(list).toHaveBeenCalledWith({ limit: 1, cursor: id });
    }
  });
});

describe("permission grant routes", () => {
  it("creates a grant from a trimmed body, answers a taken identity with 409, patches and deletes one unknown or not with 200, and searches grants by prefix a page at a time", async () => {
    {
      const forget = admin();
      const create = spyOn(permissionGrantDAO, "create").mockResolvedValue({
        ...grant,
        projectIds: [],
      });

      const response = await call("POST", "/api/permissions/grants", {
        identityId: "  ana  ",
        label: "  Team Lead  ",
        projectIds: [` ${projectA} `, projectA, projectB],
        canWrite: true,
      });
      expect(response.status).toBe(200);
      expect(create).toHaveBeenCalledWith({
        identityId: "ana",
        label: "Team Lead",
        projectIds: [projectA, projectB],
        canWrite: true,
      });
      expect(forget).toHaveBeenCalledWith(cache.keys.scopes);

      for (const body of [
        { identityId: "" },
        {
          identityId: "x",
          projectIds: Array.from({ length: 101 }, () => crypto.randomUUID()),
        },
      ])
        expect((await call("POST", "/api/permissions/grants", body)).status).toBe(
          400,
        );
      expect(create).toHaveBeenCalledTimes(1);
    }
    {
      mock.clearAllMocks();
      admin();
      spyOn(permissionGrantDAO, "create").mockRejectedValue(uniqueViolation);
      expect(
        (await call("POST", "/api/permissions/grants", { identityId: "dup" }))
          .status,
      ).toBe(409);
    }
    {
      mock.clearAllMocks();
      const forget = admin();
      const update = spyOn(permissionGrantDAO, "update").mockResolvedValue(
        undefined,
      );
      const remove = spyOn(permissionGrantDAO, "delete").mockResolvedValue(
        undefined as never,
      );

      expect(
        (
          await call("PATCH", `/api/permissions/grants/${id}`, {
            identityId: " ana-renamed ",
            label: " after ",
            addProjectIds: [projectB],
          })
        ).status,
      ).toBe(200);
      expect(update).toHaveBeenCalledWith(id, {
        identityId: "ana-renamed",
        label: "after",
        addProjectIds: [projectB],
      });
      expect((await call("DELETE", `/api/permissions/grants/${id}`)).status).toBe(
        200,
      );
      expect(remove).toHaveBeenCalledWith(id);
      expect(forget).toHaveBeenCalledTimes(2);
    }
    {
      mock.clearAllMocks();
      admin();
      const search = spyOn(permissionGrantDAO, "search").mockResolvedValue([]);

      await call(
        "GET",
        `/api/permissions/grants?q=Ana&limit=2&cursor=${id}&cursorIdentity=ana-b`,
      );
      expect(search).toHaveBeenCalledWith("Ana", {
        limit: 2,
        cursor: id,
        cursorIdentity: "ana-b",
      });
      await call("GET", "/api/permissions/grants");
      expect(search).toHaveBeenLastCalledWith("", {});
      spyOn(permissionGrantDAO, "findById").mockResolvedValue(undefined);
      expect((await call("GET", `/api/permissions/grants/${id}`)).status).toBe(
        404,
      );
    }
  });
});

describe("permission route auth", () => {
  const surfaces: Array<[string, string, unknown?]> = [
    ["GET", "/api/permissions/rules"],
    ["POST", "/api/permissions/rules", { name: "x" }],
    ["PATCH", `/api/permissions/rules/${id}`, { name: "x" }],
    ["DELETE", `/api/permissions/rules/${id}`],
    ["GET", "/api/permissions/grants"],
    ["POST", "/api/permissions/grants", { identityId: "x" }],
    ["PATCH", `/api/permissions/grants/${id}`, { identityId: "x" }],
    ["DELETE", `/api/permissions/grants/${id}`],
  ];

  it("answers 401 without a user, and 403 to a non-admin, changing nothing", async () => {
    const writes = [
      spyOn(permissionRuleDAO, "create"),
      spyOn(permissionRuleDAO, "update"),
      spyOn(permissionRuleDAO, "delete"),
      spyOn(permissionGrantDAO, "create"),
      spyOn(permissionGrantDAO, "update"),
      spyOn(permissionGrantDAO, "delete"),
    ];
    for (const [method, path, body] of surfaces)
      expect((await call(method, path, body)).status).toBe(401);

    signIn({ groups: ["writers"] });
    for (const [method, path, body] of surfaces)
      expect((await call(method, path, body)).status).toBe(403);
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });
});
