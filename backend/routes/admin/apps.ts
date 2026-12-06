import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { appDAO, appSdkDAO } from "db/dao/apps";
import { forget, keys } from "../../cache";
import type { Admin } from ".";

export const adminAppRoutes = new Elysia<
  "/apps/:appId/source-map-token",
  Admin
>({ prefix: "/apps/:appId/source-map-token" })
  .guard({ params: arktype({ appId: "string.uuid" }) })
  .get(
    "",
    async ({ params: { appId } }) =>
      (await appSdkDAO.findToken(appId)) ?? status(404, ""),
  )
  .post("/rotate", async ({ params: { appId } }) => {
    const rotated = await appSdkDAO.rotateToken(appId);
    if (!rotated)
      return (await appDAO.findById(appId))
        ? status(400, { error: "Service apps have no source maps" })
        : status(404, "");
    const { oldTokenHash, ...token } = rotated;
    if (oldTokenHash) await forget(keys.apps.byToken(oldTokenHash));
    return token;
  });
