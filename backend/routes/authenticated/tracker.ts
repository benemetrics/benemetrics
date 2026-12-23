import { Elysia } from "elysia";
import { assertFound } from "../../domain/route-schemas";
import { connectionDAO } from "db/dao/connections";
import type { Authenticated } from ".";

export const trackerRoutes = new Elysia<"/tracker", Authenticated>({ prefix: "/tracker" }).get(
  "/",
  () => assertFound(connectionDAO.tracker()),
);
