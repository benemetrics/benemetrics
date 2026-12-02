import "./arktype-config";
import { Elysia, ElysiaCustomStatusResponse } from "elysia";
import { staticPlugin } from "@elysiajs/static";
import { requireAdmin, withPermissions } from "./auth";
import {
  foreignKeyViolationConstraint,
  uniqueViolationConstraint,
} from "db/pg-errors";
import { initClickHouse, retentionCutoff } from "clickhouse";
import { join } from "node:path";
import ui from "../frontend/public/index.html";
import { startAlertSweeper } from "./alerting/sweeper";
import { startMetricsScraper } from "./domain/prometheus";
import { permissionRoutes } from "./routes/permissions";
import { appsRoutes } from "./routes/apps";
import { issueRoutes } from "./routes/issues";
import { issueDAO } from "db/dao/issues";
import { projectRoutes } from "./routes/projects";
import { featureFlagRoutes, segmentRoutes } from "./routes/feature-flags";
import { notificationRoutes } from "./routes/notifications";
import { metricsRoutes } from "./routes/metrics";
import { settingsRoutes } from "./routes/settings";
import { ingestionRoutes } from "./routes/events";
import { otlpRoutes } from "./routes/otlp";
import { openFeatureRoutes, trackRoutes } from "./routes/ofrep";
import { sourceMapUploadRoutes } from "./routes/cli";

// The side-effects consumers live in `backend/consumer-entry.ts` and never
// start here: every API replica importing them would duplicate each durable
// consumer (see the Helm `consumer` Deployment, which must stay a singleton).

const SERVER_PORT = Number(process.env.PORT) || 31337;

const publicRoutes = new Elysia({ name: "public-routes" })
  .use(ingestionRoutes)
  .use(otlpRoutes)
  .use(sourceMapUploadRoutes)
  .use(trackRoutes);

const tokenRoutes = new Elysia({ name: "token-routes" })
  .use(withPermissions)
  .use(projectRoutes)
  .use(appsRoutes)
  .use(issueRoutes)
  .use(metricsRoutes)
  .use(featureFlagRoutes)
  .use(segmentRoutes);

const adminRoutes = new Elysia({ name: "admin-routes" })
  .use(withPermissions)
  .resolve(({ user }) => {
    requireAdmin(user);
    return {};
  })
  .use(permissionRoutes)
  .use(settingsRoutes)
  .use(notificationRoutes);

export const api = new Elysia({ name: "api", prefix: "/api" })
  .use(publicRoutes)
  .use(tokenRoutes)
  .use(adminRoutes);

export const app = new Elysia({
  serve: {
    routes: {
      // SPA routes render the app shell; API requests are handed back to
      // Elysia. A bare `/*` native route answers only GET/HEAD and returns a
      // 405 for any other method whose path it matches, which would shadow
      // ingestion requests such as `/api/:id/envelope/` (the Sentry SDK
      // always appends the trailing slash).
      "/*": ui,
      "/api/*": (request: Request): Response | Promise<Response> =>
        app.fetch(request),
    },
  },
})
  .onError(({ code, error, set }) => {
    if (error instanceof ElysiaCustomStatusResponse) {
      set.status = error.code;
      return error.response;
    }
    if (code === "VALIDATION") {
      set.status = 400;
      return { error: "Invalid request", details: error };
    }
    // A body that does not parse as its content type (e.g. malformed JSON).
    if (code === "PARSE") {
      set.status = 400;
      return { error: "Invalid request body" };
    }
    if (code === "NOT_FOUND") {
      set.status = 404;
      return { error: "Not found" };
    }
    // An empty update (e.g. PATCH with `{}`) reaches Drizzle's `.set({})`,
    // which throws "No values to set" client-side. That is a bad request,
    // not a server failure.
    if (error instanceof Error && error.message === "No values to set") {
      set.status = 400;
      return { error: "No fields to update" };
    }
    const constraint = uniqueViolationConstraint(error);
    if (constraint) {
      console.error(`[CONFLICT] unique constraint violated: ${constraint}`);
      set.status = 409;
      return {
        error: `A resource with the same unique key already exists (${constraint})`,
      };
    }
    const foreignKey = foreignKeyViolationConstraint(error);
    if (foreignKey) {
      console.error(`[CONFLICT] foreign key violated: ${foreignKey}`);
      set.status = 400;
      return { error: "A referenced resource does not exist" };
    }
    console.error(
      `[${code}] ${error instanceof Error ? error.message : String(error)}`,
    );
    set.status = 500;
    return { error: "Internal Server Error" };
  })
  .use(
    await staticPlugin({
      assets: join(import.meta.dir, "../frontend/public"),
      prefix: "/",
      bunFullstack: true,
    }),
  )
  .use(api)
  .use(openFeatureRoutes);

if (import.meta.main) {
  app.listen(SERVER_PORT, async () => {
    console.log(`[Server] Sentry backend listening on port ${SERVER_PORT}`);
    try {
      await initClickHouse();
    } catch (err) {
      console.error(
        "[Server] Failed to initialize required services:",
        err instanceof Error ? err.message : err,
      );
      process.exit(1);
    }
    startAlertSweeper();
    startMetricsScraper();

    Bun.cron(process.env.ISSUE_CLEANUP_CRON ?? "0 3 * * *", async () => {
      try {
        const cutoff = await retentionCutoff();
        if (cutoff === new Date(0).toISOString()) return;
        const deleted = await issueDAO.deleteStale(
          new Date(Date.parse(cutoff) - 86_400_000).toISOString(),
        );
        if (deleted > 0) {
          console.log(`[issues] deleted ${deleted} stale issues`);
        }
      } catch (err) {
        console.error(
          "[issues] cleanup failed:",
          err instanceof Error ? err.message : err,
        );
      }
    }).unref();
  });
}

export type App = typeof app;
export default app;
