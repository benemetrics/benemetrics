import { Elysia } from "elysia";
import { base } from "./base";
import { observability } from "./observability";
import { requestTracing } from "./request-tracing";
import { authenticatedRoutes } from "./routes/authenticated";
import { adminRoutes } from "./routes/admin";

export const api = new Elysia({ name: "api" })
  .use(requestTracing(observability))
  .use(base)
  .use(new Elysia({ prefix: "/api" }).use(authenticatedRoutes).use(adminRoutes));
