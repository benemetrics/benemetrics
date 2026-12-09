/**
 * API Test: permission administration routes.
 *
 * Covers `/api/permissions`: rule/grant CRUD, normalization of the scope
 * lists, the unique-name/identity conflicts, the no-op unknown ids, the
 * 400 validations, the admin-only auth, and how a token's groups and
 * write flag shape its scope.
 *
 * Runs in-process through `app.handle` (no listener, no port).
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "db";
import { projectDAO } from "db/dao/projects";
import {
  adminRuleId,
  permissionsGrantsProjects,
  permissionsRulesProjects,
} from "db/schema/permissions";
import {
  handleFetch as fetch,
  TEST_ORIGIN,
  makeApiRequest,
  uniq,
  json,
} from "./test-helpers";
import { oidcProvider } from "e2e/oidc-provider";
import { forget, keys } from "../cache";
const api = makeApiRequest(() => TEST_ORIGIN);

async function ruleProjectIds(ruleId: string): Promise<string[]> {
  const rows = await db
    .select({ projectId: permissionsRulesProjects.projectId })
    .from(permissionsRulesProjects)
    .where(eq(permissionsRulesProjects.permissionRuleId, ruleId));
  return rows.map((row) => row.projectId);
}

async function grantProjectIds(grantId: string): Promise<string[]> {
  const rows = await db
    .select({ projectId: permissionsGrantsProjects.projectId })
    .from(permissionsGrantsProjects)
    .where(eq(permissionsGrantsProjects.permissionGrantId, grantId));
  return rows.map((row) => row.projectId);
}

interface RuleDto {
  id: string;
  name: string;
  group: string;
  projectIds: string[];
  isEnabled: boolean;
  canWrite: boolean;
  updatedAt: string;
}

interface GrantDto {
  id: string;
  identityId: string;
  label: string | null;
  projectIds: string[];
  isEnabled: boolean;
  canWrite: boolean;
  updatedAt: string;
}

/** A list row: its link count and its first 8 linked projects, named. */
type Listed<T> = Omit<T, "projectIds"> & {
  projectCount: number;
  projects: { id: string; name: string }[];
};

/** `count` new projects, oldest first (ids are UUIDv7). */
async function newProjects(count: number) {
  const created: { id: string; name: string }[] = [];
  for (let i = 0; i < count; i += 1) {
    const { id, name } = await projectDAO.create({ name: `Linked-${i}-${uniq()}` });
    created.push({ id, name });
  }
  return created;
}

let projectA = "";
let projectB = "";
let nameA = "";

beforeAll(async () => {
  const [a, b] = await Promise.all([
    projectDAO.create({ name: `PermRoute-A-${uniq()}` }),
    projectDAO.create({ name: `PermRoute-B-${uniq()}` }),
  ]);
  projectA = a.id;
  projectB = b.id;
  nameA = a.name;
});

describe("Permission rules API", () => {
  it("creates a rule, deriving the group from the name", async () => {
    const name = `  Team Alpha ${uniq()}  `;
    const response = await api("POST", "/api/permissions/rules", {
      name,
      projectIds: [`  ${projectA}  `, projectA.toUpperCase(), projectB],
    });

    expect(response.status).toBe(200);
    const rule = await json<RuleDto>(response);
    expect(rule.id).toBeDefined();
    expect(rule.name).toBe(name.trim());
    // Without an explicit group the rule's own name is the claim value,
    // lowercased.
    expect(rule.group).toBe(name.trim().toLowerCase());
    expect(rule.isEnabled).toBe(false);
    expect(rule.canWrite).toBe(false);
    // Trimmed and deduplicated case-insensitively.
    expect(rule.projectIds).toEqual([projectA, projectB]);
    expect(await ruleProjectIds(rule.id)).toEqual([projectA, projectB]);
  });

  it("deletes a project scoped by a rule and a grant without leaving rows", async () => {
    const project = await projectDAO.create({ name: `PermCascade-${uniq()}` });
    if (!project) throw new Error("project creation failed");
    const rule = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", {
        name: `Cascade Rule ${uniq()}`,
        projectIds: [project.id],
      }),
    );
    const grant = await json<{ id: string }>(
      await api("POST", "/api/permissions/grants", {
        identityId: `cascade-${uniq()}@example.test`,
        projectIds: [project.id],
      }),
    );
    expect(await ruleProjectIds(rule.id)).toEqual([project.id]);

    const deleted = await api("DELETE", `/api/projects/${project.id}`);
    expect(deleted.status).toBe(200);

    // The route deletes the project, and its links with it, at once.
    expect(await ruleProjectIds(rule.id)).toEqual([]);
    expect(await grantProjectIds(grant.id)).toEqual([]);
  });

  it("scopes a group only while its rule is enabled", async () => {
    const group = `late-${uniq()}`;
    const token = await oidcProvider.sign({
      claims: { sub: `late-${uniq()}`, groups: [group] },
    });
    const headers = { Authorization: `Bearer ${token}` };

    // Not configured yet → the token sees no projects.
    const before = await fetch(`${TEST_ORIGIN}/api/projects`, {
      headers,
    });
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual([]);

    const rule = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", {
        name: `Late Group ${uniq()}`,
        group,
        isEnabled: true,
        projectIds: [projectA],
      }),
    );

    // Creating the rule drops the cached scopes, so the token sees the
    // project on the next request without a restart.
    const admitted = await fetch(`${TEST_ORIGIN}/api/projects`, {
      headers,
    });
    expect(admitted.status).toBe(200);
    expect(
      ((await admitted.json()) as Array<{ id: string }>).map(({ id }) => id),
    ).toContain(projectA);

    await api("PATCH", `/api/permissions/rules/${rule.id}`, {
      isEnabled: false,
    });

    // A disabled rule revokes the project again.
    const revoked = await fetch(`${TEST_ORIGIN}/api/projects`, {
      headers,
    });
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual([]);
  });

  it("normalizes an explicit group and the flags", async () => {
    const response = await api("POST", "/api/permissions/rules", {
      name: `Team Beta ${uniq()}`,
      group: "  TEAM-BETA  ",
      isEnabled: true,
      canWrite: true,
    });

    expect(response.status).toBe(200);
    const rule = await json<RuleDto>(response);
    expect(rule.group).toBe("team-beta");
    expect(rule.isEnabled).toBe(true);
    expect(rule.canWrite).toBe(true);
    expect(rule.projectIds).toEqual([]);
  });

  it("lists rules and paginates with a cursor", async () => {
    const name = `List Rule ${uniq()}`;
    const created = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", {
        name,
        projectIds: [projectA],
      }),
    );

    // Newest first: the new rule heads the list.
    const [first] = await json<Listed<RuleDto>[]>(
      await api("GET", "/api/permissions/rules?limit=1"),
    );
    expect(first).toMatchObject({
      id: created.id,
      projectCount: 1,
      projects: [{ id: projectA, name: nameA }],
    });

    const page = await json<RuleDto[]>(
      await api("GET", "/api/permissions/rules?limit=1"),
    );
    expect(page.length).toBe(1);
    const cursor = page[0]!.id;
    const next = await json<RuleDto[]>(
      await api("GET", `/api/permissions/rules?limit=1&cursor=${cursor}`),
    );
    expect(next.length).toBe(1);
    expect(next[0]!.id).not.toBe(cursor);
  });

  it("names a rule's first 8 links, counts them all and pages through them", async () => {
    const linked = await newProjects(10);
    const created = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", {
        name: `Many ${uniq()}`,
        projectIds: linked.map(({ id }) => id).toReversed(),
      }),
    );
    const row = await json<Listed<RuleDto>>(
      await api("GET", `/api/permissions/rules/${created.id}`),
    );
    // Link-index order: the oldest projects, whatever order they came in.
    expect(row.projectCount).toBe(10);
    expect(row.projects).toEqual(linked.slice(0, 8));

    const path = `/api/permissions/rules/${created.id}/projects`;
    const page = await json<{ id: string; name: string }[]>(
      await api("GET", `${path}?limit=6`),
    );
    expect(page).toEqual(linked.slice(0, 6));
    expect(
      await json(await api("GET", `${path}?limit=6&cursor=${page.at(-1)!.id}`)),
    ).toEqual(linked.slice(6));
  });

  it("hides the admin rule's row and links, and 404s an unknown rule", async () => {
    for (const id of [adminRuleId, crypto.randomUUID()])
      expect((await api("GET", `/api/permissions/rules/${id}`)).status).toBe(404);
    expect(
      await json(await api("GET", `/api/permissions/rules/${adminRuleId}/projects`)),
    ).toEqual([]);
  });

  it("patches the rule, replacing the project scope", async () => {
    const created = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", {
        name: `Patch Rule ${uniq()}`,
        projectIds: [projectA],
      }),
    );

    const response = await api(
      "PATCH",
      `/api/permissions/rules/${created.id}`,
      {
        name: `  Renamed Rule ${uniq()}  `,
        group: "OPS",
        addProjectIds: [projectB, ` ${projectB} `],
        removeProjectIds: [projectA],
        isEnabled: true,
        canWrite: true,
      },
    );

    expect(response.status).toBe(200);
    const updated = await json<RuleDto>(response);
    expect(updated.name.startsWith("Renamed Rule")).toBe(true);
    expect(updated.group).toBe("ops");
    expect(updated.isEnabled).toBe(true);
    expect(updated.canWrite).toBe(true);
    expect(await ruleProjectIds(created.id)).toEqual([projectB]);
  });

  it("adds and removes links, leaving the others as they are", async () => {
    const created = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", {
        name: `Grow Rule ${uniq()}`,
        projectIds: [projectA],
      }),
    );
    const patch = (body: {
      addProjectIds?: string[];
      removeProjectIds?: string[];
    }) => api("PATCH", `/api/permissions/rules/${created.id}`, body);

    expect((await patch({ addProjectIds: [projectA, projectB] })).status).toBe(
      200,
    );
    expect((await ruleProjectIds(created.id)).toSorted()).toEqual(
      [projectA, projectB].toSorted(),
    );
    // Repeating the same change is idempotent.
    expect((await patch({ addProjectIds: [projectB] })).status).toBe(200);
    expect(await ruleProjectIds(created.id)).toHaveLength(2);
    expect((await patch({ removeProjectIds: [projectA] })).status).toBe(200);
    expect(await ruleProjectIds(created.id)).toEqual([projectB]);
    expect((await patch({ removeProjectIds: [projectA] })).status).toBe(200);
    expect(await ruleProjectIds(created.id)).toEqual([projectB]);
    // A project in both lists is removed.
    expect(
      (
        await patch({
          addProjectIds: [projectA, projectB],
          removeProjectIds: [projectB],
        })
      ).status,
    ).toBe(200);
    expect(await ruleProjectIds(created.id)).toEqual([projectA]);
  });

  it("links more projects than one patch body holds", async () => {
    const created = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", { name: `Wide ${uniq()}` }),
    );
    const many = await Promise.all(
      Array.from({ length: 101 }, async (_, i) =>
        (
          await json<{ id: string }>(
            await api("POST", "/api/projects", { name: `wide-${i}-${uniq()}` }),
          )
        ).id,
      ),
    );
    for (const ids of [many.slice(0, 100), many.slice(100)])
      expect(
        (
          await api("PATCH", `/api/permissions/rules/${created.id}`, {
            addProjectIds: ids,
          })
        ).status,
      ).toBe(200);
    expect(await ruleProjectIds(created.id)).toHaveLength(101);
  });

  it("patches a rule without touching its project scope", async () => {
    const created = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", {
        name: `Keep Scope ${uniq()}`,
        projectIds: [projectA],
      }),
    );

    const response = await api(
      "PATCH",
      `/api/permissions/rules/${created.id}`,
      { isEnabled: true },
    );

    expect(response.status).toBe(200);
    const updated = await json<RuleDto>(response);
    expect(updated.isEnabled).toBe(true);
    expect(await ruleProjectIds(created.id)).toEqual([projectA]);
  });

  it("rejects renaming a rule onto an existing name (409)", async () => {
    const first = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", {
        name: `Clash One ${uniq()}`,
      }),
    );
    const second = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", {
        name: `Clash Two ${uniq()}`,
      }),
    );

    const response = await api("PATCH", `/api/permissions/rules/${second.id}`, {
      name: first.name,
    });
    expect(response.status).toBe(409);
    expect((await json<{ error: string }>(response)).error).toContain(
      "already exists",
    );
  });

  it("treats an unknown rule patch and delete as no-ops", async () => {
    const missing = crypto.randomUUID();
    expect(
      (
        await api("PATCH", `/api/permissions/rules/${missing}`, {
          name: `x-${uniq()}`,
        })
      ).status,
    ).toBe(200);
    expect(
      (await api("DELETE", `/api/permissions/rules/${missing}`)).status,
    ).toBe(200);
  });

  it("deletes a rule and its project links", async () => {
    const created = await json<RuleDto>(
      await api("POST", "/api/permissions/rules", {
        name: `Delete Rule ${uniq()}`,
        projectIds: [projectA],
      }),
    );

    expect(
      (await api("DELETE", `/api/permissions/rules/${created.id}`)).status,
    ).toBe(200);
    expect(await ruleProjectIds(created.id)).toEqual([]);
    expect(
      (await api("DELETE", `/api/permissions/rules/${created.id}`)).status,
    ).toBe(200);
  });

  it("rejects invalid scopes and missing names (400)", async () => {
    expect(
      (
        await api("POST", "/api/permissions/rules", {
          name: "",
        })
      ).status,
    ).toBe(400);

    const tooMany = Array.from({ length: 101 }, (_, index) => `p-${index}`);
    expect(
      (
        await api("POST", "/api/permissions/rules", {
          name: `Too Many ${uniq()}`,
          projectIds: tooMany,
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await api("POST", "/api/permissions/rules", {
          name: `Too Long ${uniq()}`,
          projectIds: ["x".repeat(129)],
        })
      ).status,
    ).toBe(400);
  });

  it("rejects a non-UUID or empty project id in a rule scope (400)", async () => {
    for (const projectId of ["not-a-uuid", ""]) {
      const response = await api("POST", "/api/permissions/rules", {
        name: `bad-scope-${uniq()}`,
        projectIds: [projectId],
      });
      expect(response.status).toBe(400);
    }
  });

  it("maps a duplicate rule name on create to 409", async () => {
    const name = `Duplicate Create ${uniq()}`;
    expect(
      (
        await api("POST", "/api/permissions/rules", {
          name,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api("POST", "/api/permissions/rules", {
          name,
        })
      ).status,
    ).toBe(409);
  });
});

describe("Permission grants API", () => {
  it("creates a grant with a trimmed identity and label", async () => {
    const identityId = `  identity-${uniq()}  `;
    const response = await api("POST", "/api/permissions/grants", {
      identityId,
      label: "  Team Lead  ",
      projectIds: [` ${projectA} `, projectA, projectB],
      isEnabled: true,
      canWrite: true,
    });

    expect(response.status).toBe(200);
    const grant = await json<GrantDto>(response);
    expect(grant.id).toBeDefined();
    expect(grant.identityId).toBe(identityId.trim());
    expect(grant.label).toBe("Team Lead");
    expect(grant.isEnabled).toBe(true);
    expect(grant.canWrite).toBe(true);
    expect(grant.projectIds).toEqual([projectA, projectB]);
    expect(await grantProjectIds(grant.id)).toEqual([projectA, projectB]);
  });

  it("rejects scopes pointing at a missing project", async () => {
    const missing = crypto.randomUUID();
    const rule = await api("POST", "/api/permissions/rules", {
      name: `missing-${uniq()}`,
      projectIds: [missing],
    });
    expect(rule.status).toBe(409);

    const grant = await api("POST", "/api/permissions/grants", {
      identityId: `missing-${uniq()}`,
      projectIds: [missing],
    });
    expect(grant.status).toBe(409);
  });

  it("defaults an omitted label to null", async () => {
    const grant = await json<GrantDto>(
      await api("POST", "/api/permissions/grants", {
        identityId: `no-label-${uniq()}`,
      }),
    );
    expect(grant.label).toBeNull();
  });

  it("searches grants by identity prefix, ignoring case, a page at a time", async () => {
    const prefix = `Search-${uniq()}`;
    const [b, a, c] = [`${prefix}-b`, `${prefix}-A`, `${prefix}-c`];
    for (const identityId of [b, a, c])
      await api("POST", "/api/permissions/grants", {
        identityId,
        projectIds: identityId === a ? [projectA] : [],
      });
    const search = async (query: string) =>
      json<Listed<GrantDto>[]>(
        await api("GET", `/api/permissions/grants?${query}`),
      );
    const all = await search(`q=${prefix.toLowerCase()}`);
    expect(all.map(({ identityId }) => identityId)).toEqual([a, b, c]);
    expect(all[0]).toMatchObject({
      projectCount: 1,
      projects: [{ id: projectA, name: nameA }],
    });
    const first = await search(`q=${prefix}&limit=2`);
    expect(first.map(({ identityId }) => identityId)).toEqual([a, b]);
    const rest = await search(
      `q=${prefix}&limit=2&cursor=${first[1]!.id}&cursorIdentity=${encodeURIComponent(b)}`,
    );
    expect(rest.map(({ identityId }) => identityId)).toEqual([c]);
    expect(await search(`q=${prefix}-z`)).toEqual([]);
  });

  it("names a grant's first 8 links, counts them all and pages through them", async () => {
    const linked = await newProjects(10);
    const created = await json<GrantDto>(
      await api("POST", "/api/permissions/grants", {
        identityId: `many-${uniq()}`,
        projectIds: linked.map(({ id }) => id).toReversed(),
      }),
    );
    expect(
      await json(await api("GET", `/api/permissions/grants/${created.id}`)),
    ).toMatchObject({ projectCount: 10, projects: linked.slice(0, 8) });
    const path = `/api/permissions/grants/${created.id}/projects`;
    const page = await json<{ id: string }[]>(await api("GET", `${path}?limit=6`));
    expect(page).toEqual(linked.slice(0, 6));
    expect(
      await json(await api("GET", `${path}?limit=6&cursor=${page.at(-1)!.id}`)),
    ).toEqual(linked.slice(6));
    expect(
      (await api("GET", `/api/permissions/grants/${crypto.randomUUID()}`)).status,
    ).toBe(404);
  });

  it("patches the grant: its projects, identity and label", async () => {
    const created = await json<GrantDto>(
      await api("POST", "/api/permissions/grants", {
        identityId: `patch-${uniq()}`,
        label: "before",
        projectIds: [projectA],
      }),
    );

    const response = await api(
      "PATCH",
      `/api/permissions/grants/${created.id}`,
      {
        identityId: `  ${created.identityId}-renamed  `,
        label: "  after  ",
        addProjectIds: [projectB],
        removeProjectIds: [projectA],
        isEnabled: true,
        canWrite: true,
      },
    );

    expect(response.status).toBe(200);
    const updated = await json<GrantDto>(response);
    expect(updated.identityId).toBe(`${created.identityId}-renamed`);
    expect(updated.label).toBe("after");
    expect(updated.isEnabled).toBe(true);
    expect(updated.canWrite).toBe(true);
    expect(await grantProjectIds(created.id)).toEqual([projectB]);
  });

  it("patches a grant without touching its project scope", async () => {
    const created = await json<GrantDto>(
      await api("POST", "/api/permissions/grants", {
        identityId: `keep-${uniq()}`,
        projectIds: [projectA],
      }),
    );

    const response = await api(
      "PATCH",
      `/api/permissions/grants/${created.id}`,
      { isEnabled: true },
    );
    expect(response.status).toBe(200);
    const updated = await json<GrantDto>(response);
    expect(updated.isEnabled).toBe(true);
    expect(await grantProjectIds(created.id)).toEqual([projectA]);
  });

  it("rejects renaming a grant onto an existing identity (409)", async () => {
    const first = await json<GrantDto>(
      await api("POST", "/api/permissions/grants", {
        identityId: `clash-one-${uniq()}`,
      }),
    );
    const second = await json<GrantDto>(
      await api("POST", "/api/permissions/grants", {
        identityId: `clash-two-${uniq()}`,
      }),
    );

    const response = await api(
      "PATCH",
      `/api/permissions/grants/${second.id}`,
      { identityId: first.identityId },
    );
    expect(response.status).toBe(409);
    expect((await json<{ error: string }>(response)).error).toContain(
      "already exists",
    );
  });

  it("treats an unknown grant patch and delete as no-ops", async () => {
    const missing = crypto.randomUUID();
    expect(
      (
        await api("PATCH", `/api/permissions/grants/${missing}`, {
          identityId: `x-${uniq()}`,
        })
      ).status,
    ).toBe(200);
    expect(
      (await api("DELETE", `/api/permissions/grants/${missing}`)).status,
    ).toBe(200);
  });

  it("deletes a grant and its project links", async () => {
    const created = await json<GrantDto>(
      await api("POST", "/api/permissions/grants", {
        identityId: `delete-${uniq()}`,
        projectIds: [projectA],
      }),
    );

    expect(
      (await api("DELETE", `/api/permissions/grants/${created.id}`)).status,
    ).toBe(200);
    expect(await grantProjectIds(created.id)).toEqual([]);
    expect(
      (await api("DELETE", `/api/permissions/grants/${created.id}`)).status,
    ).toBe(200);
  });

  it("rejects an empty identity and an oversized scope (400)", async () => {
    expect(
      (
        await api("POST", "/api/permissions/grants", {
          identityId: "",
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await api("POST", "/api/permissions/grants", {
          identityId: `too-many-${uniq()}`,
          projectIds: Array.from({ length: 101 }, (_, index) => `p-${index}`),
        })
      ).status,
    ).toBe(400);
  });

  it("maps a duplicate identity on create to 409", async () => {
    const identityId = `duplicate-${uniq()}`;
    expect(
      (
        await api("POST", "/api/permissions/grants", {
          identityId,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api("POST", "/api/permissions/grants", {
          identityId,
        })
      ).status,
    ).toBe(409);
  });
});

describe("Permission route auth", () => {
  it("requires admin auth on every permissions surface", async () => {
    const missingId = crypto.randomUUID();
    const unauth = { "Content-Type": "application/json" };
    const cases: Array<[string, string, unknown?]> = [
      ["GET", "/api/permissions/rules"],
      ["POST", "/api/permissions/rules", { name: `no-auth-${uniq()}` }],
      ["PATCH", `/api/permissions/rules/${missingId}`, { name: "x" }],
      ["DELETE", `/api/permissions/rules/${missingId}`],
      ["GET", "/api/permissions/grants"],
      ["POST", "/api/permissions/grants", { identityId: `no-auth-${uniq()}` }],
      ["PATCH", `/api/permissions/grants/${missingId}`, { identityId: "x" }],
      ["DELETE", `/api/permissions/grants/${missingId}`],
    ];

    for (const [method, path, body] of cases) {
      const response = await api(method, path, body, unauth);
      expect(response.status).toBe(401);
    }
  });

  it("refuses a non-admin writer (403) and changes nothing", async () => {
    const group = `perm-writer-${uniq()}`;
    await api("POST", "/api/permissions/rules", {
      name: group,
      group,
      isEnabled: true,
      canWrite: true,
    });
    const token = `Bearer ${await oidcProvider.sign({
      claims: { sub: `perm-${uniq()}`, groups: [group] },
    })}`;
    const identityId = `escalate-${uniq()}`;

    expect(
      (await api("GET", "/api/permissions/rules", undefined, token)).status,
    ).toBe(403);
    expect(
      (await api("POST", "/api/permissions/grants", { identityId }, token))
        .status,
    ).toBe(403);
    const grants = await json<Array<{ identityId: string }>>(
      await api("GET", "/api/permissions/grants?limit=100"),
    );
    expect(grants.some((grant) => grant.identityId === identityId)).toBe(false);
  });
});

describe("Permission scope follows the token's groups", () => {
  it("drops a project the identity reached through a group it left, once the scopes are forgotten", async () => {
    const project = await json<{ id: string }>(
      await api("POST", "/api/projects", { name: `Scoped-${uniq()}` }),
    );
    // Both groups need a rule, or the identity gate 401s.
    const [group, other] = [`scope-${uniq()}`, `other-${uniq()}`];
    for (const [name, projectIds] of [
      [group, [project.id]],
      [other, []],
    ] as const)
      await api("POST", "/api/permissions/rules", {
        name,
        group: name,
        projectIds,
        isEnabled: true,
      });
    const sub = `member-${uniq()}`;
    const status = async (groups: string[]) =>
      (
        await api(
          "GET",
          `/api/projects/${project.id}`,
          undefined,
          `Bearer ${await oidcProvider.sign({ claims: { sub, groups } })}`,
        )
      ).status;
    expect(await status([group])).toBe(200);
    // The answer is cached per user id, not per groups: it holds until the
    // TTL or the next permission change.
    expect(await status([other])).toBe(200);
    await forget(keys.scopes);
    expect(await status([other])).toBe(404);
  });
});

describe("Project read reports write access", () => {
  it("is true for a writer and false for a read-only identity", async () => {
    const project = await json<{ id: string }>(
      await api("POST", "/api/projects", { name: `Rw-${uniq()}` }),
    );
    for (const canWrite of [true, false]) {
      const group = `rw-${uniq()}`;
      await api("POST", "/api/permissions/rules", {
        name: group,
        group,
        projectIds: [project.id],
        isEnabled: true,
        canWrite,
      });
      const token = await oidcProvider.sign({
        claims: { sub: `rw-${uniq()}`, groups: [group] },
      });
      const read = await json<{ canWrite: boolean }>(
        await api(
          "GET",
          `/api/projects/${project.id}`,
          undefined,
          `Bearer ${token}`,
        ),
      );
      expect(read.canWrite).toBe(canWrite);
    }
  });
});
