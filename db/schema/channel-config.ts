import { sql, type SQL } from "drizzle-orm";
import { alertChannelKeys } from "../../shared/alert-connections";

const kinds = Object.entries(alertChannelKeys);

export function channelConfig(channelId: SQL, type: SQL): SQL<Record<string, unknown>> {
  return sql`case ${type} ${sql.join(kinds.map(([kind]) => {
    const table = sql.identifier(`alert_channel_${kind}`);
    return sql`when ${kind} then coalesce((select jsonb_strip_nulls(to_jsonb(c) - 'channel_id') from ${table} c where c.channel_id = ${channelId}), '{}'::jsonb)`;
  }), sql` `)} else '{}'::jsonb end`;
}

// CTEs consume the inserted or updated parent row. Each table is touched only
// for its type; deleting an old type also drops its configuration row.
export function writeChannelConfig(input: Record<string, unknown>): SQL {
  const config = sql`${JSON.stringify(input)}::text::jsonb`;
  const ctes: SQL[] = [];
  for (const [kind, columns] of kinds) {
    const table = sql.identifier(`alert_channel_${kind}`);
    const configCte = sql.identifier(`${kind}_config`);
    ctes.push(sql`${sql.identifier(`${kind}_old`)} as (delete from ${table} where channel_id in (select id from saved where type <> ${kind}))`);
    const names = columns.map((column) => sql.identifier(column));
    const values = columns.map((column) => sql`(jsonb_populate_record(null::${table}, ${config})).${sql.identifier(column)}`);
    const updates = columns.length
      ? columns.map((column) => sql`${sql.identifier(column)} = case when ${config} ? ${column} then excluded.${sql.identifier(column)} else ${table}.${sql.identifier(column)} end`)
      : [sql`channel_id = excluded.channel_id`];
    ctes.push(sql`${configCte} as (insert into ${table} (channel_id${names.length ? sql`, ${sql.join(names, sql`, `)}` : sql``}) select saved.id${values.length ? sql`, ${sql.join(values, sql`, `)}` : sql``} from saved where type = ${kind} on conflict (channel_id) do update set ${sql.join(updates, sql`, `)} returning channel_id as id, *)`);
  }
  return sql.join(ctes, sql`, `);
}

export function writtenChannelConfig(): SQL {
  return sql`case saved.type ${sql.join(kinds.map(([kind]) => {
    const config = sql.identifier(`${kind}_config`);
    return sql`when ${kind} then coalesce((select jsonb_strip_nulls(to_jsonb(c) - 'channel_id' - 'id') from ${config} c), '{}'::jsonb)`;
  }), sql` `)} else '{}'::jsonb end`;
}
