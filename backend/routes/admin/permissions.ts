import { permissionGrantDAO } from "db/dao/permissions/grants";
import { Elysia } from "elysia";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import {
  permissionGrantBodySchema,
  permissionGrantPatchSchema,
  permissionRuleBodySchema,
  permissionRulePatchSchema,
} from "../../protocol/permissions";
import { cursorQuery, idParams } from "../../domain/route-schemas";
import { forget, keys } from "../../cache";

// The bodies arrive trimmed and validated (see protocol/permissions). Every
// write retires the cached scopes after its commit.
export const permissionRoutes = new Elysia({ prefix: "/permissions" })
  .get("/rules", ({ query }) => permissionRuleDAO.list(query), {
    query: cursorQuery,
  })
  .get("/grants", ({ query }) => permissionGrantDAO.list(query), {
    query: cursorQuery,
  })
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
