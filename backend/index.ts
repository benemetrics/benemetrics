import "./arktype-config";
import { Elysia } from "elysia";
import { api } from "./api";
import { staticPlugin } from "@elysiajs/static";
import { initClickHouse, retentionCutoff, retentionDAO } from "clickhouse";
import { setBucketTtl } from "./s3-ttl";
import { join } from "node:path";
import ui from "../frontend/public/index.html";
import { startAlertSweeper } from "./alerting/sweeper";
import { startMetricsScraper } from "./domain/prometheus";
import { issueDAO } from "db/dao/issues";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import { forget, keys } from "./cache";

// The side-effects consumers live in `backend/consumer-entry.ts` and never
// start here: every API replica importing them would duplicate each durable
// consumer (see the Helm `consumer` Deployment, which must stay a singleton).

const SERVER_PORT = Number(process.env.PORT) || 31337;

// The admin rule follows the configured admin group; a changed group changes
// whose sources include it, so the cached scopes are retired.
await permissionRuleDAO.setAdminGroup(process.env.OIDC_ADMIN_GROUP ?? "admin");
await forget(keys.scopes);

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
  // First: its global error mapping applies only to routes registered after
  // it, and the static plugin's routes must answer 404 as JSON too.
  .use(api)
  .use(
    await staticPlugin({
      assets: join(import.meta.dir, "../frontend/public"),
      prefix: "/",
      bunFullstack: true,
    }),
  );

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
    // The bucket lifecycle follows the events TTL and always expires the
    // source map upload chunks; set at boot too, so a new bucket gets both.
    const { error } = await retentionDAO
      .read()
      .then(({ interval }) =>
        setBucketTtl(interval?.amount ?? 0, interval?.unit ?? "day"),
      )
      .catch((err: Error) => ({ error: err.message }));
    if (error) console.error(`[s3] Failed to set the bucket lifecycle: ${error}`);
    startAlertSweeper();
    startMetricsScraper();

    Bun.cron(process.env.ISSUE_CLEANUP_CRON ?? "0 3 * * *", async () => {
      try {
        const cutoff = await retentionCutoff();
        if (cutoff === new Date(0).toISOString()) return;
        const before = new Date(Date.parse(cutoff) - 86_400_000).toISOString();
        let deleted = 0;
        for (let page = 1000; page === 1000; deleted += page)
          page = await issueDAO.deleteStale(before);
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
