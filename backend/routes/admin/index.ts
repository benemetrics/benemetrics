import { env } from "bun";
import { Elysia, status } from "elysia";
import { bearerUser, type User } from "../../auth";
import { permissionRoutes } from "./permissions";
import { settingsRoutes } from "./settings";
import { connectionRoutes } from "./connections";
import { alertConnectionRoutes } from "./alert-connections";
import { aiConnectionRoutes } from "./ai-connection";
import { notificationRoutes } from "./notifications";
import { deadEventRoutes } from "./dead-events";
import { adminProjectRoutes } from "./projects";
import { adminAppRoutes } from "./apps";
import { adminAppRepositoryRoutes } from "./app-repository";
import { adminAppQueryKeyRoutes } from "./app-query-keys";
import { adminJobRoutes } from "./jobs";

/** The context an admin route module receives from this resolver. */
export type Admin = {
  decorator: {};
  store: {};
  derive: {};
  resolve: { user: User };
};

export const adminRoutes = new Elysia({ name: "admin-routes" })
  .resolve(async ({ request }) => {
    const user = await bearerUser(request);
    if (!user.groups.has((env.OIDC_ADMIN_GROUP ?? "admin").toLowerCase()))
      return status(403, { error: "Admin access required" });
    return { user };
  })
  .use(permissionRoutes)
  .use(settingsRoutes)
  .use(connectionRoutes)
  .use(alertConnectionRoutes)
  .use(aiConnectionRoutes)
  .use(notificationRoutes)
  .use(deadEventRoutes)
  .use(adminProjectRoutes)
  .use(adminAppRoutes)
  .use(adminAppRepositoryRoutes)
  .use(adminAppQueryKeyRoutes)
  .use(adminJobRoutes);
