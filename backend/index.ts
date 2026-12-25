import "./arktype-config";
import { Elysia } from "elysia";
import { api } from "./api";
import { ingest } from "./ingest";
import { staticPlugin } from "@elysiajs/static";
import { initClickHouse, retentionCutoff, retentionDAO } from "clickhouse";
import { setBucketTtlWhenReady } from "./s3-ttl";
import { join } from "node:path";
import { renderPage } from "../frontend/server";
import { oidcMetadata } from "./auth";
import { startAlertSweeper } from "./alerting/sweeper";
import { startLlmRollup } from "./llm-rollup";
import { issueDAO } from "db/dao/issues";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import { forget, keys } from "./cache";
import { observability } from "./observability";
import { startGrpcServer } from "./grpc-otlp";
import { catalog } from "./models-dev";

// The side-effects consumers live in `backend/consumer-entry.ts` and never
// start here: every API replica importing them would duplicate each durable
// consumer (see the Helm `consumer` Deployment, which must stay a singleton).

const SERVER_PORT = Number(process.env.PORT) || 31337;

// In production the DSN-facing routes and the OTLP gRPC listener run in their
// own process (`ingest-entry.ts`). In development and tests this one serves
// them too, so a single process still takes SDK traffic; so does a
// single-node deployment (Compose) that sets INGEST_IN_API=true.
const servesIngest = process.env.NODE_ENV !== "production" || process.env.INGEST_IN_API === "true";

// The admin rule follows the configured admin group; a changed group changes
// whose sources include it, so the cached scopes are retired.
await permissionRuleDAO.setAdminGroup(process.env.OIDC_ADMIN_GROUP ?? "admin");
await forget(keys.scopes);

export const app = new Elysia()
  // First: its global error mapping applies only to routes registered after
  // it, and the static plugin's routes must answer 404 as JSON too.
  .use(api)
  .use(
    await staticPlugin({
      assets: process.env.NODE_ENV === "production" ? join(import.meta.dir, "public") : join(import.meta.dir, "../frontend/public"),
      prefix: "/",
      alwaysStatic: true,
    }),
  )
  .onAfterHandle(({ request, set }) => {
    if (/^\/assets\/.+-[a-z0-9]{8,}\.[a-z0-9]+$/.test(new URL(request.url).pathname))
      set.headers["cache-control"] = "public, max-age=31536000, immutable";
  })
  .use(await staticPlugin({
    assets: process.env.NODE_ENV === "production" ? join(import.meta.dir, "assets") : join(import.meta.dir, "../dist/assets"),
    prefix: "/assets",
    alwaysStatic: process.env.NODE_ENV === "production",
    maxAge: 0,
    directive: "no-cache",
  }))
  .get("/", ({ request }) => renderPage(request.url, oidcMetadata))
  .get("/*", ({ request, status }) => {
    const path = new URL(request.url).pathname;
    if (path === "/api" || path.startsWith("/api/") || path.startsWith("/assets/")) return status(404, { error: "Not found" });
    return renderPage(request.url, oidcMetadata);
  });

if (servesIngest) app.use(ingest);

if (import.meta.main) {
  try {
    await initClickHouse();
  } catch (err) {
    console.error(
      "[Server] Failed to initialize required services:",
      err instanceof Error ? err.message : err,
    );
    observability.report(err);
    await observability.flush();
    process.exit(1);
  }
  await catalog.refresh();
  const grpcPort = servesIngest ? Number(process.env.OTLP_GRPC_PORT ?? 4317) : 0;
  const grpcServer = grpcPort > 0 ? startGrpcServer(grpcPort) : undefined;
  app.listen(SERVER_PORT, async () => {
    console.log(`[Server] Sentry backend listening on port ${SERVER_PORT}`);
    if (grpcServer)
      console.log(`[Server] OTLP gRPC listening on port ${grpcPort}`);
    Bun.cron("0 * * * *", () => catalog.refresh()).unref();
    // The bucket lifecycle follows the events TTL and always expires the
    // source map upload chunks; set at boot too, so a new bucket gets both.
    // Not awaited: it waits for a bucket the chart creates after this boot.
    void setBucketTtlWhenReady(async () => {
      const { interval } = await retentionDAO.read();
      return { amount: interval?.amount ?? 0, unit: interval?.unit ?? "day" };
    })
      .catch((err: Error) => ({ error: err.message }))
      .then(({ error }) => {
        if (error)
          console.error(`[s3] Failed to set the bucket lifecycle: ${error}`);
      });
    startAlertSweeper();
    startLlmRollup();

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
        observability.report(err);
      }
    }).unref();
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, async () => {
      grpcServer?.close();
      await Promise.race([app.stop(), Bun.sleep(5_000)]);
      process.exit(0);
    });
}

export type App = typeof app;
export default app;
