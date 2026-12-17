import { Elysia } from "elysia";
import { ingestionRoutes } from "./events";
import { sourceMapUploadRoutes } from "./cli";
import { trackRoutes } from "./ofrep";
import { queryRoutes } from "./query";

export const publicRoutes = new Elysia({ name: "public-routes" })
  .use(ingestionRoutes)
  .use(sourceMapUploadRoutes)
  .use(trackRoutes)
  .use(queryRoutes);
