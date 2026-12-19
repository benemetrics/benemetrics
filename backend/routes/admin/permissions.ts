import { permissionGrantDAO } from "db/dao/permissions/grants";
import { Elysia } from "elysia";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import {
  permissionGrantBodySchema,
  permissionGrantPatchSchema,
  permissionRuleBodySchema,
  permissionRulePatchSchema,
} from "../../protocol/permissions";
import { assertFound, cursorQuery, idCursorQuery, idParams } from "../../domain/route-schemas";
import { type as arktype } from "arktype";
import { forget, keys } from "../../cache";

// The bodies arrive trimmed and validated (see protocol/permissions). Every
// write retires the cached scopes after its commit.
export const permissionRoutes = new Elysia({ prefix: "/permissions" })
  .get(
    "/rules",
    {
      query: cursorQuery,
    },
    ({ query }) => permissionRuleDAO.list(query),
  )
  // A row again after a change: its link count and first 8 projects.
  .get("/rules/:id", { params: idParams }, ({ params: { id } }) =>
    assertFound(permissionRuleDAO.findById(id)),
  )
  // Every link, a page at a time, for the picker's Linked tab.
  .get(
    "/rules/:id/projects",
    { params: idParams, query: idCursorQuery },
    ({ params: { id }, query }) => permissionRuleDAO.projects(id, query),
  )
  // The grants, searched by identity prefix (empty lists them all).
  .get(
    "/grants",
    {
      query: arktype({
        "q?": "string <= 200",
        "cursor?": "string.uuid",
        "cursorIdentity?": "string",
        "limit?": "string.integer.parse",
      }),
    },
    ({ query: { q, ...page } }) => permissionGrantDAO.search(q ?? "", page),
  )
  .get("/grants/:id", { params: idParams }, ({ params: { id } }) =>
    assertFound(permissionGrantDAO.findById(id)),
  )
  .get(
    "/grants/:id/projects",
    { params: idParams, query: idCursorQuery },
    ({ params: { id }, query }) => permissionGrantDAO.projects(id, query),
  )
  .post("/rules", { body: permissionRuleBodySchema }, async ({ body }) => {
    // A rule matches the provider group it names; without an explicit
    // group the rule's own name is the claim value.
    const created = await permissionRuleDAO.create({
      ...body,
      group: body.group ?? body.name,
    });
    await forget(keys.scopes);
    return created;
  })
  .patch(
    "/rules/:id",
    { params: idParams, body: permissionRulePatchSchema },
    async ({ params: { id }, body }) => {
      const updated = await permissionRuleDAO.update(id, body);
      await forget(keys.scopes);
      return updated;
    },
  )
  .delete("/rules/:id", { params: idParams }, async ({ params: { id } }) => {
    await permissionRuleDAO.delete(id);
    await forget(keys.scopes);
  })
  .post("/grants", { body: permissionGrantBodySchema }, async ({ body }) => {
    const created = await permissionGrantDAO.create(body);
    await forget(keys.scopes);
    return created;
  })
  .patch(
    "/grants/:id",
    { params: idParams, body: permissionGrantPatchSchema },
    async ({ params: { id }, body }) => {
      const updated = await permissionGrantDAO.update(id, body);
      await forget(keys.scopes);
      return updated;
    },
  )
  .delete("/grants/:id", { params: idParams }, async ({ params: { id } }) => {
    await permissionGrantDAO.delete(id);
    await forget(keys.scopes);
  });
