import { eq, sql, type SQL } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { alertChannelKeys } from "../../shared/alert-connections";
import { channelTables } from "./alert-channel-types";
import { alertChannels, channelPublicFields } from "./alerts";

const qb = new QueryBuilder();

export function channelConfig(channelId: SQL, type: SQL): SQL<Record<string, unknown>> {
  return sql`case ${type} ${sql.join(Object.keys(alertChannelKeys).map((kind) => {
    const table = channelTables[kind as keyof typeof channelTables];
    const config = qb
      .select({ config: sql`jsonb_strip_nulls(to_jsonb(${table}) - 'channel_id')` })
      .from(table)
      .where(eq(table.channelId, channelId));
    return sql`when ${kind} then coalesce(${config}, '{}'::jsonb)`;
  }), sql` `)} else '{}'::jsonb end`;
}

export const channelWithConfigFields = {
  ...channelPublicFields,
  config: channelConfig(sql`${alertChannels.id}`, sql`${alertChannels.type}`),
};
