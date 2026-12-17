import { Elysia } from "elysia";
import { alertConnectionDAO } from "db/dao/alerts/connections";
import type { Authenticated } from ".";
import { idCursorQuery } from "../../domain/route-schemas";

export const alertConnectionOptionRoutes = new Elysia<"/alert-connections", Authenticated>({
  prefix: "/alert-connections",
}).get("/", ({ query }) => alertConnectionDAO.options(query), { query: idCursorQuery });
