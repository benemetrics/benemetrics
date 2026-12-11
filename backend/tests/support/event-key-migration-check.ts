process.env.CLICKHOUSE_DATABASE = `event_key_check_${crypto.randomUUID().replaceAll("-", "")}`;
const { chCommand, chCommandOnce, chQuery, closeClickHouse } = await import('../../../clickhouse/client.ts');
const { raw } = await import('../../../clickhouse/params.ts');
const { events, eventsMv, natsEvents } = await import('../../../clickhouse/schema/events.ts');
const { migration } = await import('../../../clickhouse/migrations/0018_events_app_key.ts');
const command = (s: string) => chCommand(raw(s));
const rows = <T>(s: string, p: any = {}) => chQuery<T>(raw(s, p));
const dbname = process.env.CLICKHOUSE_DATABASE;
try {
 for (const [failAt, after] of [[0, false], ...Array.from({ length: 11 }, (_, i) => [[i + 1, false], [i + 1, true]]).flat()] as [number, boolean][]) {
  await command(`DROP DATABASE IF EXISTS ${dbname} SYNC`);
  await command(`CREATE DATABASE ${dbname}`);
  await command(events.createTableSql({ ttlExpression: 'receivedAt + toIntervalDay(21)' }).replace(', `appId`)', ')'));
  await command(`CREATE TABLE ${natsEvents.qualifiedName} (${natsEvents.columnNames.map((name) => `\`${name}\` String`).join(", ")}) ENGINE = Memory`);
  await command(eventsMv.createSql);
  await command(`INSERT INTO ${events.qualifiedName} (id, projectId, appId, envelopeHeader, envelopeItems, release, receivedAt) VALUES ('id', 'project', 'app-a', '{}', '[]', 'a', now64(3)), ('other', 'project', 'app-b', '{}', '[]', 'b', now64(3))`);
  let count = 0;
  const step = async (s: string, once = false) => {
    count++;
    if (count === failAt && !after) throw new Error("injected");
    if (once) await chCommandOnce(raw(s));
    else await command(s);
    if (count === failAt && after) throw new Error("injected");
  };
  const db = { rows, command: (s: string) => step(s), commandOnce: (s: string) => step(s, true) };
  try { await migration.statements(db); } catch (e) { if ((e as Error).message !== 'injected') throw e; }
  await migration.statements({ rows, command, commandOnce: (s) => chCommandOnce(raw(s)) });
  const table = await rows<any>(`SELECT sorting_key, create_table_query FROM system.tables WHERE database='${dbname}' AND name='benemetrics_events'`);
  const data = await rows<any>(`SELECT id, appId FROM ${events.qualifiedName} FINAL ORDER BY id`);
  const projections = await rows<any>(`SELECT name FROM system.projections WHERE database='${dbname}' AND table='benemetrics_events' ORDER BY name`);
  const attached = await rows<any>(`SELECT name FROM system.tables WHERE database='${dbname}' AND name IN ('nats_events', 'benemetrics_events_mv')`);
  if (!table[0]?.sorting_key.includes('appId') || !table[0]?.create_table_query.includes('toIntervalDay(21)') || data.length !== 2 || projections.length !== 3 || attached.length !== 2) throw new Error(`bad state after ${failAt}: ${JSON.stringify({table,data,projections,attached})}`);
  await command(`INSERT INTO ${events.qualifiedName} (id, projectId, appId, envelopeHeader, envelopeItems, release, receivedAt) VALUES ('collision', 'project', 'app-a', '{}', '[]', 'a', now64(3)), ('collision', 'project', 'app-b', '{}', '[]', 'b', now64(3))`);
  const collision = await rows<any>(`SELECT appId FROM ${events.qualifiedName} FINAL WHERE id='collision'`);
  if (collision.length !== 2) throw new Error(`collision after ${failAt}`);
  await command(`INSERT INTO ${natsEvents.qualifiedName} (id, projectId, appId, envelopeHeader, envelopeItems, release, receivedAt) VALUES ('post-swap', 'project', 'app-b', '{}', '[]', 'b', '${new Date().toISOString()}')`);
  const viewRows = await rows<any>(`SELECT id FROM ${events.qualifiedName} WHERE id='post-swap'`);
  if (viewRows.length !== 1) throw new Error('view no longer writes to current table');
  console.log(`recovery point ${failAt} ${after ? 'after' : 'before'} passed`);
 }
} finally { await command(`DROP DATABASE IF EXISTS ${dbname} SYNC`); await closeClickHouse(); }
