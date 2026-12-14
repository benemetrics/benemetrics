import { permissionGrantDAO } from "db/dao/permissions/grants";
import { Elysia } from "elysia";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import {
  permissionGrantBodySchema,
  permissionGrantPatchSchema,
  permissionRuleBodySchema,
  permissionRulePatchSchema,
} from "../../protocol/permissions";
import {
  assertFound,
  cursorQuery,
  idCursorQuery,
  idParams,
} from "../../domain/route-schemas";
import { type as arktype } from "arktype";
import { forget, keys } from "../../cache";

// The bodies arrive trimmed and validated (see protocol/permissions). Every
// write retires the cached scopes after its commit.
export const permissionRoutes = new Elysia({ prefix: "/permissions" })
  .get("/rules", ({ query }) => permissionRuleDAO.list(query), {
    query: cursorQuery,
  })
  // A row again after a change: its link count and first 8 projects.
  .get(
    "/rules/:id",
    ({ params: { id } }) => assertFound(permissionRuleDAO.findById(id)),
    { params: idParams },
  )
  // Every link, a page at a time, for the picker's Linked tab.
  .get(
    "/rules/:id/projects",
    ({ params: { id }, query }) => permissionRuleDAO.projects(id, query),
    { params: idParams, query: idCursorQuery },
  )
  // The grants, searched by identity prefix (empty lists them all).
  .get(
    "/grants",
    ({ query: { q, ...page } }) => permissionGrantDAO.search(q ?? "", page),
    {
      query: arktype({
        "q?": "string <= 200",
        "cursor?": "string.uuid",
        "cursorIdentity?": "string",
        "limit?": "string.integer.parse",
      }),
    },
  )
  .get(
    "/grants/:id",
    ({ params: { id } }) => assertFound(permissionGrantDAO.findById(id)),
    { params: idParams },
  )
  .get(
    "/grants/:id/projects",
    ({ params: { id }, query }) => permissionGrantDAO.projects(id, query),
    { params: idParams, query: idCursorQuery },
  )
  .post(
    "/rules",
    async ({ body }) => {
      // A rule matches the provider group it names; without an explicit
      // group the rule's own name is the claim value.
      const created = await permissionRuleDAO.create({
        ...body,
        group: body.group ?? body.name,
      });
      await forget(keys.scopes);
      return created;
    },
    { body: permissionRuleBodySchema },
  )
  .patch(
    "/rules/:id",
    async ({ params: { id }, body }) => {
      const updated = await permissionRuleDAO.update(id, body);
      await forget(keys.scopes);
      return updated;
    },
    { params: idParams, body: permissionRulePatchSchema },
  )
  .delete(
    "/rules/:id",
    async ({ params: { id } }) => {
      await permissionRuleDAO.delete(id);
      await forget(keys.scopes);
    },
    { params: idParams },
  )
  .post(
    "/grants",
    async ({ body }) => {
      const created = await permissionGrantDAO.create(body);
      await forget(keys.scopes);
      return created;
    },
    { body: permissionGrantBodySchema },
  )
  .patch(
    "/grants/:id",
    async ({ params: { id }, body }) => {
      const updated = await permissionGrantDAO.update(id, body);
      await forget(keys.scopes);
      return updated;
    },
    { params: idParams, body: permissionGrantPatchSchema },
  )
  .delete(
    "/grants/:id",
    async ({ params: { id } }) => {
      await permissionGrantDAO.delete(id);
      await forget(keys.scopes);
    },
    { params: idParams },
  );
