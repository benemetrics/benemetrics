import { Elysia } from "elysia";
import { bearerUser } from "../../auth";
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
  resolve: { access: Access } & R;
};

export const authenticatedRoutes = new Elysia({ name: "authenticated-routes" })
  .resolve(async ({ request }) => ({
    access: accessFor(await bearerUser(request)),
  }))
  .use(projectRoutes)
  .use(appsRoutes)
  .use(trackerRoutes)
  .use(alertConnectionOptionRoutes);
