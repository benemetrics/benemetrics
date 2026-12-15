import { sql, type SQL } from "drizzle-orm";

const fields = {
  slack: [["channel"], ["token", "webhookUrl"]],
  email: [["host", "from", "to", "port", "user"], ["password"]],
  pagerduty: [["severity", "custom_details"], ["routing_key"]],
  webhook: [["url"], ["secret", "headers"]],
  rocketchat: [[], ["webhookUrl"]],
  opsgenie: [["priority", "region", "responders", "tags"], ["api_key"]],
  msteams: [[], ["webhookUrl"]],
  victorops: [["routing_key", "message_type", "entity_display_name"], ["api_key"]],
} as const;

// Only delivery reads merge secret values into the configuration.
export function channelConfig(channelId: SQL, type: SQL, delivery = false): SQL<Record<string, unknown>> {
  return sql`case ${type} ${sql.join(Object.keys(fields).map((kind) => {
    const table = sql.identifier(`alert_channel_${kind}`);
    const secrets = sql.identifier(`alert_channel_${kind}_secrets`);
    return sql`when ${kind} then coalesce((select jsonb_strip_nulls(to_jsonb(c) - 'channel_id') ${delivery ? sql`|| coalesce(jsonb_strip_nulls(to_jsonb(s) - 'channel_id'), '{}'::jsonb)` : sql``} from ${table} c ${delivery ? sql`left join ${secrets} s on s.channel_id = c.channel_id` : sql``} where c.channel_id = ${channelId}), '{}'::jsonb)`;
  }), sql` `)} else '{}'::jsonb end`;
}

export function configuredSecrets(channelId: SQL, type: SQL, written = false): SQL<string[]> {
  return sql`case ${type} ${sql.join(Object.entries(fields).map(([kind, [, names]]) => {
    const table = sql.identifier(written ? `${kind}_secrets` : `alert_channel_${kind}_secrets`);
    const matches = names.map((name) => sql`case when s.${sql.identifier(name)} is not null and s.${sql.identifier(name)}::text <> '' then ${name}::text end`);
    return sql`when ${kind} then coalesce((select array_remove(array[${sql.join(matches, sql`, `)}], null) from ${table} s where s.${sql.identifier(written ? "id" : "channel_id")} = ${channelId}), array[]::text[])`;
  }), sql` `)} else array[]::text[] end`;
}

// CTEs consume the inserted or updated parent row. Each table is touched only
// for its type; deleting an old type also cascades its secret row.
export function writeChannelConfig(input: Record<string, unknown>): SQL {
  const config = sql`${JSON.stringify(input)}::text::jsonb`;
  const ctes: SQL[] = [];
  for (const [kind, groups] of Object.entries(fields)) {
    const table = sql.identifier(`alert_channel_${kind}`);
    const secretTable = sql.identifier(`alert_channel_${kind}_secrets`);
    const configCte = sql.identifier(`${kind}_config`);
    const secretCte = sql.identifier(`${kind}_secrets`);
    const oldCte = sql.identifier(`${kind}_old`);
    ctes.push(sql`${oldCte} as (delete from ${table} where channel_id in (select id from saved where type <> ${kind}))`);
    for (const [target, cte, columns, parent] of [
      [table, configCte, groups[0], sql`saved`],
      [secretTable, secretCte, groups[1], configCte],
    ] as const) {
      const names = columns.map((column) => sql.identifier(column));
      const values = columns.map((column) => sql`(jsonb_populate_record(null::${target}, ${config})).${sql.identifier(column)}`);
      const updates = columns.length
        ? columns.map((column) => sql`${sql.identifier(column)} = case when ${config} ? ${column} then excluded.${sql.identifier(column)} else ${target}.${sql.identifier(column)} end`)
        : [sql`channel_id = excluded.channel_id`];
      ctes.push(sql`${cte} as (insert into ${target} (channel_id${names.length ? sql`, ${sql.join(names, sql`, `)}` : sql``}) select ${parent}.id${values.length ? sql`, ${sql.join(values, sql`, `)}` : sql``} from ${parent}${parent === configCte ? sql`` : sql` where type = ${kind}`} on conflict (channel_id) do update set ${sql.join(updates, sql`, `)} returning channel_id as id, *)`);
    }
  }
  return sql.join(ctes, sql`, `);
}

export function writtenChannelConfig(): SQL {
  return sql`case saved.type ${sql.join(Object.keys(fields).map((kind) => {
    const config = sql.identifier(`${kind}_config`);
    return sql`when ${kind} then coalesce((select jsonb_strip_nulls(to_jsonb(c) - 'channel_id' - 'id') from ${config} c), '{}'::jsonb)`;
  }), sql` `)} else '{}'::jsonb end`;
}
