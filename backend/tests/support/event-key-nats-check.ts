process.env.CLICKHOUSE_DATABASE = `event_key_nats_${crypto.randomUUID().replaceAll('-', '')}`;
const { connect } = await import('@nats-io/transport-node');
const { AckPolicy, jetstream, jetstreamManager } = await import('@nats-io/jetstream');
const { chCommand, chCommandOnce, chQuery, closeClickHouse } = await import('../../../clickhouse/client.ts');
const { raw } = await import('../../../clickhouse/params.ts');
const { events, eventsMv, natsEvents } = await import('../../../clickhouse/schema/events.ts');
const { migration } = await import('../../../clickhouse/migrations/0018_events_app_key.ts');
const { natsEngineConfig } = await import('../../../clickhouse/config.ts');
const suffix = crypto.randomUUID().replaceAll('-', '');
const stream = `keytest_${suffix}`;
const subject = `keytest.${suffix}`;
const nc = await connect({ servers: process.env.NATS_SERVERS ?? 'nats://localhost:4222', user: process.env.NATS_AUTH_USER ?? 'sentries-auth', pass: process.env.NATS_AUTH_PASSWORD ?? 'sentries-dev-auth-pass' });
const manager = await jetstreamManager(nc);
const js = jetstream(nc);
const command = (s: string) => chCommand(raw(s));
const rows = <T>(s: string, p: any = {}) => chQuery<T>(raw(s, p));
try {
 await manager.streams.add({ name: stream, subjects: [subject] });
 await manager.consumers.add(stream, { durable_name: natsEvents.spec.consumer, filter_subject: subject, ack_policy: AckPolicy.Explicit });
 await command(`CREATE DATABASE ${process.env.CLICKHOUSE_DATABASE}`);
 await command(events.createTableSql().replace(', `appId`)', ')'));
 await command(natsEvents.createTableSql({ ...natsEngineConfig, stream }).replace(natsEvents.spec.subject, subject));
 await command(eventsMv.createSql);
 await migration.statements({rows, command: async (s: string) => {
  await command(s);
  if (s.startsWith('DETACH TABLE')) await js.publish(subject, new TextEncoder().encode(JSON.stringify({id:'buffered', projectId:'p', appId:'a', envelopeHeader:'{}', envelopeItems:'[]', release:'r', receivedAt:new Date().toISOString(), type:'error'}) + '\n'));
 }, commandOnce:(s:string)=>chCommandOnce(raw(s))});
 let found = false;
 for (let i=0; i<50; i++) {
  const data = await rows<any>(`SELECT id FROM ${events.qualifiedName} WHERE id='buffered'`);
  if (data.length) { found = true; break; }
  await Bun.sleep(200);
 }
 if (!found) throw new Error('buffered message did not reach new store');
 console.log('message published while source detached reached the rebuilt table');
} finally {
 await command(`DROP DATABASE IF EXISTS ${process.env.CLICKHOUSE_DATABASE} SYNC`);
 await manager.streams.delete(stream);
 await nc.close();
 await closeClickHouse();
}
