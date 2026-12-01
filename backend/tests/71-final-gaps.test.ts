/**
 * Final small gaps: parameter composition, segment resolution, admin
 * guards and FK error extraction.
 */
import { describe, it, expect } from "bun:test";
import { projectDAO } from "db/dao/projects";
import { foreignKeyViolationConstraint } from "db/pg-errors";
import { resolveSegments } from "../domain/flag-validation";
import { mergeParams, raw, where } from "clickhouse/params";
import { requireAdmin } from "../auth";
import { handleFetch, TEST_ORIGIN, uniq } from "./test-helpers";
import { expectHttpError, expectHttpErrorAsync } from "./assert-http";

describe("ClickHouse parameter composition", () => {
  it("merges fragments and rejects duplicate names", () => {
    expect(raw("x", { a: 1 })).toEqual({ sql: "x", params: { a: 1 } });
    expect(mergeParams([{ a: 1 }, { b: 2 }])).toEqual({ a: 1, b: 2 });
    expect(() => mergeParams([{ a: 1 }, { a: 2 }])).toThrow("duplicate");
    expect(where([])).toEqual({ sql: "", params: {} });
    expect(where([false, undefined, null])).toEqual({ sql: "", params: {} });
    expect(where([raw("a = {a}", { a: 1 }), raw("b = {b}", { b: 2 })])).toEqual(
      {
        sql: "WHERE a = {a} AND b = {b}",
        params: { a: 1, b: 2 },
      },
    );
  });
});

describe("segment resolution", () => {
  it("returns no audience when omitted and rejects foreign ids", async () => {
    const project = await projectDAO.create({ name: `NoDefault-${uniq()}` });

    // No groups means nobody: nothing is auto-created, even without apps.
    const created = await resolveSegments(project.id, undefined);
    expect(created).toEqual([]);

    await expectHttpErrorAsync(
      resolveSegments(project.id, [crypto.randomUUID()]),
      400,
      "does not belong to this project",
    );
  });
});

describe("auth guards", () => {
  it("rejects non-admins and non-Bearer schemes", async () => {
    expectHttpError(
      () => requireAdmin({ isAdmin: false }),
      403,
      "Admin access required",
    );
    const basic = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
      headers: { authorization: "Basic abc" },
    });
    expect(basic.status).toBe(401);
    expect(await basic.json()).toEqual({
      error: "Unauthorized - Admin authentication required",
    });
  });
});

describe("FK error extraction", () => {
  it("extracts foreign-key constraint names from nested errors", () => {
    expect(
      foreignKeyViolationConstraint({ code: "23503", constraint: "fk_direct" }),
    ).toBe("fk_direct");
    expect(
      foreignKeyViolationConstraint({
        code: 23503,
        message:
          'insert or update violates foreign key constraint "fk_message"',
      }),
    ).toBe("fk_message");
    expect(foreignKeyViolationConstraint({ code: "23503" })).toBe("unknown");
    expect(
      foreignKeyViolationConstraint({
        cause: { code: "23503", constraint: "fk_nested" },
      }),
    ).toBe("fk_nested");
    expect(foreignKeyViolationConstraint(null)).toBeUndefined();
    expect(foreignKeyViolationConstraint({ code: "other" })).toBeUndefined();
  });
});
