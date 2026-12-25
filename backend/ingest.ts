import { Elysia } from "elysia";
import { base } from "./base";
import { publicRoutes } from "./routes/public";
import { openFeatureRoutes } from "./routes/public/ofrep";

// The routes SDKs and the CLI reach with a DSN. Served by its own process
// (`ingest-entry.ts`) so it scales apart from the UI and the admin API.
export const ingest = new Elysia({ name: "ingest" })
  .use(base)
  .use(new Elysia({ prefix: "/api" }).use(publicRoutes))
  .use(openFeatureRoutes);
