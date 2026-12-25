import { Elysia } from "elysia";
import { base } from "./base";
import { authenticatedRoutes } from "./routes/authenticated";
import { adminRoutes } from "./routes/admin";

// The UI-facing routes, apart from the server (index.ts: the UI, the boot
// work, the listener), so unit tests drive it with `api.handle` and start
// nothing else. The DSN-facing routes live in `ingest.ts`.
export const api = new Elysia({ name: "api" })
  .use(base)
  .use(new Elysia({ prefix: "/api" }).use(authenticatedRoutes).use(adminRoutes));
