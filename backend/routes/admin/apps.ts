import { Elysia, status } from "elysia";
import { assertFound } from "../../domain/route-schemas";
import { type as arktype } from "arktype";
import { appDAO, appSdkDAO } from "db/dao/apps";
import { repoBranchSchema, repoUrlSchema } from "shared/apps";
import { forget, keys } from "../../cache";
import type { Admin } from ".";

export const adminAppRoutes = new Elysia<"/apps/:appId", Admin>({
  prefix: "/apps/:appId",
})
  .guard({ params: arktype({ appId: "string.uuid" }) })
  .put(
    "/repository",
    async ({ params: { appId }, body }) =>
      assertFound(appDAO.update(appId, body)),
    {
      body: arktype({
        repoUrl: repoUrlSchema.or("null"),
        repoBranch: repoBranchSchema.or("null"),
      }).onUndeclaredKey("reject"),
    },
  )
  .get(
    "/source-map-token",
    async ({ params: { appId } }) =>
      assertFound(appSdkDAO.findToken(appId)),
  )
  .post("/source-map-token/rotate", async ({ params: { appId } }) => {
    const rotated = await appSdkDAO.rotateToken(appId);
    if (rotated === undefined) return status(404, "");
    if (rotated === null)
      return status(400, { error: "Service apps have no source maps" });
    const { oldTokenHash, ...token } = rotated;
    if (oldTokenHash) await forget(keys.apps.byToken(oldTokenHash));
    return token;
  });
