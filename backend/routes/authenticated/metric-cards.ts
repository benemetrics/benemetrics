import { Elysia } from "elysia";
import { metricCardDAO } from "db/dao/metric-cards";
import type { AppScoped } from "./apps";

// The app's Performance tab cards. Not paged: an app holds at most 12.
export const metricCardRoutes = new Elysia<"/metric-cards", AppScoped>({
  prefix: "/metric-cards",
}).get("/", ({ app }) => metricCardDAO.list(app.id));
