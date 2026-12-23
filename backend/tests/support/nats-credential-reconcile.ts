import type { Params } from "../../../clickhouse/params";

process.env.CLICKHOUSE_DATABASE = `nats_rotation_${crypto.randomUUID().replaceAll("-", "")}`;

const { connect } = await import("@nats-io/transport-node");
const { AckPolicy, jetstream, jetstreamManager } = await import("@nats-io/jetstream");
const { chCommand, chQuery, closeClickHouse } = await import("../../../clickhouse/client");
const { raw } = await import("../../../clickhouse/params");
const { natsEngineConfig } = await import("../../../clickhouse/config");
const {
  natsEvents, events, eventsMv, issueEvents,
  issueEventsMv,
} = await import("../../../clickhouse/schema/events");
const { natsMetrics } = await import("../../../clickhouse/schema/metrics");
const { natsFlagExposures } = await import("../../../clickhouse/schema/flag-exposures");
const { natsFlagMetrics } = await import("../../../clickhouse/schema/flag-metrics");
const { reconcileNatsTables } = await import("../../../clickhouse/migrations/reconcile-nats");

const suffix = crypto.randomUUID().replaceAll("-", "");
const stream = `rotation_${suffix}`;
const tables = [natsEvents, natsMetrics, natsFlagExposures, natsFlagMetrics];
for (const [index, table] of tables.entries()) table.spec.subject = `rotation.${suffix}.${index}`;
natsEngineConfig.stream = stream;

const nc = await connect({
  servers: process.env.NATS_SERVERS ?? "nats://localhost:4222",
  user: process.env.NATS_AUTH_USER ?? "sentries-auth",
  pass: process.env.NATS_AUTH_PASSWORD ?? "sentries-dev-auth-pass",
});
const manager = await jetstreamManager(nc);
const js = jetstream(nc);
const command = (sql: string) => chCommand(raw(sql));
const rows = <T>(sql: string, params: Params = {}) => chQuery<T>(raw(sql, params));
const databaseUrl = process.env.DATABASE_URL ?? "rotation-test";

try {
  await manager.streams.add({ name: stream, subjects: tables.map((table) => table.spec.subject) });
  for (const table of tables)
    await manager.consumers.add(stream, {
      durable_name: table.spec.consumer,
      filter_subject: table.spec.subject,
      ack_policy: AckPolicy.Explicit,
    });
  await command(`CREATE DATABASE ${process.env.CLICKHOUSE_DATABASE}`);
  await command(events.createTableSql());
  await command(issueEvents.createTableSql());
  await command(natsEvents.createTableSql());
  await command(eventsMv.createSql);
  await command(issueEventsMv.createSql);
  await reconcileNatsTables({ command, rows }, databaseUrl);
  await command(`ALTER TABLE ${natsEvents.qualifiedName} MODIFY COMMENT 'old credentials'`);

  let interrupted = false;
  try {
    await reconcileNatsTables({
      rows,
      command: async (sql) => {
        await command(sql);
        if (!interrupted && sql.startsWith("DROP TABLE") && sql.includes("nats_events")) {
          interrupted = true;
          await js.publish(natsEvents.spec.subject, new TextEncoder().encode(JSON.stringify({
            id: "buffered", projectId: "p", appId: "a", envelopeHeader: "{}",
            envelopeItems: "[]", release: "r", receivedAt: new Date().toISOString(),
            issueEvents: JSON.stringify([{ eventId: "evt", fingerprint: "f", title: "buffered" }]),
          }) + "\n"));
          throw new Error("injected interruption");
        }
      },
    }, databaseUrl);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "injected interruption") throw error;
  }
  if (!interrupted) throw new Error("source was not rebuilt");
  await reconcileNatsTables({ command, rows }, databaseUrl);
  let received = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    const stored = await rows<{ id: string }>(`SELECT id FROM ${events.qualifiedName} WHERE id = 'buffered'`);
    const issues = await rows<{ eventId: string }>(`SELECT eventId FROM ${issueEvents.qualifiedName} WHERE eventId = 'evt'`);
    if (stored.length && issues.length) { received = true; break; }
    await Bun.sleep(200);
  }
  if (!received) throw new Error("queued event did not reach both views");
  const query = `SELECT name, toString(uuid) AS uuid FROM system.tables WHERE database = '${process.env.CLICKHOUSE_DATABASE}' AND engine = 'NATS' ORDER BY name`;
  const before = await rows(query);
  await reconcileNatsTables({ command, rows }, databaseUrl);
  if (JSON.stringify(before) !== JSON.stringify(await rows(query))) throw new Error("matching sources were rebuilt");
  console.log("reconciliation recovered queued events");
} finally {
  await command(`DROP DATABASE IF EXISTS ${process.env.CLICKHOUSE_DATABASE} SYNC`);
  await manager.streams.delete(stream);
  await nc.close();
  await closeClickHouse();
}
