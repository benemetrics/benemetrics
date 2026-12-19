import { Elysia } from "elysia";
import { alertConnectionDAO } from "db/dao/alerts/connections";
import type { Authenticated } from ".";
import { idCursorQuery } from "../../domain/route-schemas";

export const alertConnectionOptionRoutes = new Elysia<"/alert-connections", "local", Authenticated>(
  {
    prefix: "/alert-connections",
  },
).get("/", { query: idCursorQuery }, ({ query }) => alertConnectionDAO.options(query));
