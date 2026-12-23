import "./arktype-config";
// Side-effects worker: the issue/alert consumers and the background jobs.
// The API (`backend/index.ts`) never starts these; run this file as its own
// process (Helm `consumer` Deployment, `bun backend/consumer-entry.ts` in
// dev). `startConsumers` attaches the loops; the open NATS subscriptions
// keep the process alive. Postgres migrations apply on import
// (see `db/index.ts`); ClickHouse tables are ensured by the API boot, which
// the chart's wait-for-api gate orders first.
const { healthResponse, startConsumers, stopConsumers } = await import("./consumer");
const { jobs } = await import("./jobs");
const { jobHandlers } = await import("./jobs/handlers");
const { catalog } = await import("./models-dev");
const health = Bun.serve({
  port: Number(process.env.HEALTH_PORT) || 8081,
  fetch: (request) => healthResponse(new URL(request.url).pathname),
});
await catalog.refresh();
Bun.cron("0 * * * *", () => catalog.refresh()).unref();
startConsumers();
// The background jobs (backend/jobs). Safe on any number of processes: each
// job goes to one worker.
await jobs.start(jobHandlers);

const shutdown = async () => {
  try {
    await stopConsumers();
    await jobs.stop();
    await health.stop();
  } finally {
    process.exit(0);
  }
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());

console.log("[consumer] side-effects worker running");
