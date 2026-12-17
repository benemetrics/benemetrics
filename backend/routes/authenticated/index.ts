import { Elysia, status } from "elysia";
import { bearerUser, keyScope } from "../../auth";
import { accessFor, type Access } from "../../access";
import { projectRoutes } from "./projects";
import { appsRoutes } from "./apps";
import { trackerRoutes } from "./tracker";
import { alertConnectionOptionRoutes } from "./alert-connections";

/** The context a child route module receives from this resolver (plus `R`). */
export type Authenticated<R = {}> = {
  decorator: {};
  store: {};
  derive: {};
  resolve: { access: Access; keyed: boolean } & R;
};

export const authenticatedRoutes = new Elysia({ name: "authenticated-routes" })
  .resolve(async ({ request }) => {
    const scope = await keyScope(request);
    const access: Access = scope
      ? {
          project: async () => undefined,
          app: async (appId) =>
            appId === scope.appId
              ? { id: appId, projectId: scope.projectId, writable: false }
              : undefined,
          scope: () => {
            throw status(403, { error: "Forbidden" });
          },
        }
      : accessFor(await bearerUser(request));
    return { access, keyed: scope !== undefined };
  })
  .use(projectRoutes)
  .use(appsRoutes)
  .use(trackerRoutes)
  .use(alertConnectionOptionRoutes);
