import { Elysia, status } from "elysia";
import { connectionDAO } from "db/dao/connections";
import type { Authenticated } from ".";

export const trackerRoutes = new Elysia<"/tracker", "local", Authenticated>({
  prefix: "/tracker",
}).get("/", async () => (await connectionDAO.tracker()) ?? status(404, ""));
