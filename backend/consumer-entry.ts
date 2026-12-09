// Side-effects worker: the issue/alert consumers.
// The API (`backend/index.ts`) never starts these; run this file as its own
// process (Helm `consumer` Deployment, `bun backend/consumer-entry.ts` in
// dev). `startConsumers` attaches the loops; the open NATS subscriptions
// keep the process alive. Postgres migrations apply on import
// (see `db/index.ts`); ClickHouse tables are ensured by the API boot, which
// the chart's wait-for-api gate orders first.
const { startConsumers, stopConsumers } = await import("./consumer");
startConsumers();

const shutdown = async () => {
  try {
    await stopConsumers();
  } finally {
    process.exit(0);
  }
};
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());

console.log("[consumer] side-effects worker running");
