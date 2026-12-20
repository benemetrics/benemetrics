import { Elysia, status } from "elysia";
import { bearerUser, keyScope, type User } from "../../auth";
import { accessFor, type Access } from "../../access";
import { projectRoutes } from "./projects";
import { appsRoutes } from "./apps";
import { issueSuggestionRoutes } from "./issues";
import { aiRoutes } from "./ai";
import { trackerRoutes } from "./tracker";
import { alertConnectionOptionRoutes } from "./alert-connections";

/** The context a child route module receives from this resolver (plus `R`). */
export type Authenticated<R = {}> = {
  decorator: {};
  store: {};
  derive: {};
  resolve: { access: Access; keyed: boolean; user: User | undefined } & R;
};

export const authenticatedRoutes = new Elysia({ name: "authenticated-routes" })
  .resolve(async ({ request }) => {
    const scope = await keyScope(request);
    if (!scope) {
      const user = await bearerUser(request);
      return { access: accessFor(user), keyed: false, user };
    }
    const access: Access = {
      isAdmin: false,
      project: async () => undefined,
      app: async (appId) =>
        appId === scope.appId
          ? { id: appId, projectId: scope.projectId, writable: false }
          : undefined,
      scope: () => {
        throw status(403, { error: "Forbidden" });
      },
    };
    return { access, keyed: true, user: undefined };
  })
  .use(projectRoutes)
  .use(aiRoutes)
  .use(appsRoutes)
  .use(issueSuggestionRoutes)
  .use(trackerRoutes)
  .use(alertConnectionOptionRoutes);
