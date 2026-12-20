const { manager, nats } = await import("../../nats");
const { natsEvents } = await import("../../../clickhouse/schema/events");
const { natsMetrics } = await import("../../../clickhouse/schema/metrics");
const { natsFlagExposures } = await import("../../../clickhouse/schema/flag-exposures");
const { natsFlagMetrics } = await import("../../../clickhouse/schema/flag-metrics");

const limits: Record<string, number | undefined> = {};
for (const { spec } of [natsEvents, natsMetrics, natsFlagExposures, natsFlagMetrics])
  limits[spec.consumer] = (await manager.consumers.info("CONSUMERS", spec.consumer)).config.max_ack_pending;
console.log(JSON.stringify(limits));
await nats.close();
process.exit(0);
