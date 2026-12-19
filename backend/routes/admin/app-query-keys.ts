import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { appQueryKeyDAO } from "db/dao/app-query-keys";
import { forget, keys } from "../../cache";
import type { Admin } from ".";

export const adminAppQueryKeyRoutes = new Elysia<"/apps/:appId/query-key", "local", Admin>({
  prefix: "/apps/:appId/query-key",
})
  .guard({ schema: "merge", params: arktype({ appId: "string.uuid" }) })
  .get("", async ({ params: { appId } }) => (await appQueryKeyDAO.find(appId)) ?? status(404, ""))
  .post("/rotate", async ({ params: { appId } }) => {
    const rotated = await appQueryKeyDAO.rotate(appId);
    if (!rotated) return status(404, "");
    const { oldTokenHash, ...key } = rotated;
    if (oldTokenHash) await forget(keys.apps.byQueryKey(oldTokenHash));
    return key;
  })
  .delete("", async ({ params: { appId } }) => {
    const revoked = await appQueryKeyDAO.revoke(appId);
    if (revoked) await forget(keys.apps.byQueryKey(revoked.tokenHash));
  });
