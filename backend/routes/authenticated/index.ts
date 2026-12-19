import { Elysia } from "elysia";
import { bearerUser, type User } from "../../auth";
import { accessFor, type Access } from "../../access";
import { projectRoutes } from "./projects";
import { appsRoutes } from "./apps";
import { issueSuggestionRoutes } from "./issues";
import { aiRoutes } from "./ai";

/** The context a child route module receives from this resolver (plus `R`). */
export type Authenticated<R = {}> = {
  decorator: {};
  store: {};
  derive: {};
  resolve: { access: Access; user: User } & R;
};

export const authenticatedRoutes = new Elysia({ name: "authenticated-routes" })
  .resolve(async ({ request }) => {
    const user = await bearerUser(request);
    return { access: accessFor(user), user };
  })
  .use(projectRoutes)
  .use(aiRoutes)
  .use(appsRoutes)
  .use(issueSuggestionRoutes);
