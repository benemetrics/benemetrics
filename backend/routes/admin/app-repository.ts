import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { appDAO } from "db/dao/apps";
import { repoBranchSchema, repoUrlSchema } from "shared/apps";
import type { Admin } from ".";

export const adminAppRepositoryRoutes = new Elysia<
  "/apps/:appId/repository",
  Admin
>({ prefix: "/apps/:appId/repository" })
  .guard({ params: arktype({ appId: "string.uuid" }) })
  .put(
    "",
    async ({ params: { appId }, body }) =>
      (await appDAO.update(appId, body)) ?? status(404, ""),
    {
      body: arktype({
        repoUrl: repoUrlSchema.or("null"),
        repoBranch: repoBranchSchema.or("null"),
      }).onUndeclaredKey("reject"),
    },
  );
