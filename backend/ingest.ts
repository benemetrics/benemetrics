import { Elysia } from "elysia";
import { base } from "./base";
import { publicCors } from "./cors";
import { publicRoutes } from "./routes/public";
import { openFeatureRoutes } from "./routes/public/ofrep";

export const ingest = new Elysia({ name: "ingest" })
  .use(base)
  .use(publicCors)
  .use(new Elysia({ prefix: "/api" }).use(publicRoutes))
  .use(openFeatureRoutes);
