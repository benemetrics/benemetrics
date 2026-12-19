import { Elysia } from "elysia";
import { jobDAO } from "db/dao/jobs";
import { idCursorQuery } from "../../domain/route-schemas";
import type { Admin } from ".";

// The background jobs that keep failing (see backend/jobs), newest first, a
// page at a time. Read-only: they retry on their own, and dropping one (a
// purge, a delete) would break what its change promised.
export const adminJobRoutes = new Elysia<"/jobs", "local", Admin>({
  prefix: "/jobs",
}).get(
  "/",
  {
    query: idCursorQuery,
  },
  ({ query }) => jobDAO.listFailing(query),
);
