import { permissionGrantDAO } from "../../db/dao/permissions/grants";
import { Elysia } from "elysia";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import {
  normalizeScopeList,
  permissionGrantBodySchema,
  permissionGrantPatchSchema,
  permissionRuleBodySchema,
  permissionRulePatchSchema,
} from "../protocol/permissions";
import { cursorQuery, idParams } from "../domain/route-schemas";
import { invalidatePermissions } from "../auth";

export const permissionRoutes = new Elysia({ prefix: "/permissions" })
  .get(
    "/rules",
    ({ query }) =>
      permissionRuleDAO.list({
        cursor: query.cursor,
        limit: query.limit,
      }),
    {
      query: cursorQuery,
    },
  )
  .get(
    "/grants",
    ({ query }) =>
      permissionGrantDAO.list({
        cursor: query.cursor,
        limit: query.limit,
      }),
    {
      query: cursorQuery,
    },
  )
  .post(
    "/rules",
    async ({ body }) => {
      const created = await permissionRuleDAO.create({
        ...body,
        name: body.name.trim(),
        // A rule matches the provider group it names; without an explicit
        // group the rule's own name is the claim value.
        group: (body.group ?? body.name).trim(),
        projectIds: normalizeScopeList(body.projectIds ?? [], "projectIds"),
      });
      await invalidatePermissions();
      return created;
    },
    { body: permissionRuleBodySchema },
  )
  .patch(
    "/rules/:id",
    async ({ params: { id }, body }) => {
      const { name, group, projectIds, ...passthrough } = body;
      const updated = await permissionRuleDAO.update(id, {
        ...passthrough,
        ...(name !== undefined ? { name: name.trim() } : {}),
        ...(group !== undefined ? { group } : {}),
        ...(projectIds !== undefined
          ? { projectIds: normalizeScopeList(projectIds, "projectIds") }
          : {}),
      });
      await invalidatePermissions();
      return updated;
    },
    { params: idParams, body: permissionRulePatchSchema },
  )
  .delete(
    "/rules/:id",
    async ({ params: { id } }) => {
      await permissionRuleDAO.delete(id);
      await invalidatePermissions();
      return { success: true };
    },
    { params: idParams },
  )
  .post(
    "/grants",
    async ({ body }) => {
      const created = await permissionGrantDAO.create({
        ...body,
        identityId: body.identityId.trim(),
        label: body.label?.trim() ?? null,
        projectIds: normalizeScopeList(body.projectIds ?? [], "projectIds"),
      });
      await invalidatePermissions();
      return created;
    },
    { body: permissionGrantBodySchema },
  )
  .patch(
    "/grants/:id",
    async ({ params: { id }, body }) => {
      const { identityId, label, projectIds, ...passthrough } = body;
      const updated = await permissionGrantDAO.update(id, {
        ...passthrough,
        ...(identityId !== undefined ? { identityId: identityId.trim() } : {}),
        ...(label !== undefined ? { label: label?.trim() ?? null } : {}),
        ...(projectIds !== undefined
          ? { projectIds: normalizeScopeList(projectIds, "projectIds") }
          : {}),
      });
      await invalidatePermissions();
      return updated;
    },
    {
      params: idParams,
      body: permissionGrantPatchSchema,
    },
  )
  .delete(
    "/grants/:id",
    async ({ params: { id } }) => {
      await permissionGrantDAO.delete(id);
      await invalidatePermissions();
      return { success: true };
    },
    { params: idParams },
  );
