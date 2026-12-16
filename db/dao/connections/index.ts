import { db } from "db";
import { connections } from "db/schema/connections";
import { desc, eq, lt, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { whereNotNull } from "db/utils";

export type ConnectionRow = {
  id: string;
  name: string;
  type: "linear";
  updatedAt: string;
  secretsConfigured: string[];
};

export const connectionDAO = {
  create: (data: { name: string; apiKey: string }) =>
    db
      .execute<ConnectionRow>(sql`with saved as (
        insert into connections (name, type) values (${data.name}, 'linear')
        on conflict (type) where type = 'linear' do nothing
        returning *
      ), secret as (
        insert into connection_linear_secrets (connection_id, api_key) select id, ${data.apiKey} from saved
      )
      select id, name, type, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt", array['api_key'] as "secretsConfigured" from saved`)
      .then(([row]) => row),

  list: (after?: string, limit?: number) =>
    db
      .select({
        id: connections.id,
        name: connections.name,
        type: sql<"linear">`${connections.type}`,
        updatedAt: connections.updatedAt,
        secretsConfigured: sql<string[]>`array['api_key']`,
      })
      .from(connections)
      .where(whereNotNull(lt, connections.id, after))
      .orderBy(desc(connections.id))
      .limit(cursorLimit(limit)),

  update: (id: string, data: { name?: string; apiKey?: string }) =>
    db
      .execute<ConnectionRow>(sql`with saved as (
        update connections set name = coalesce(${data.name ?? null}, name), updated_at = now()
        where id = ${id}::uuid returning *
      ), secret as (
        update connection_linear_secrets set api_key = coalesce(${data.apiKey ?? null}, api_key)
        where connection_id in (select id from saved)
      )
      select id, name, type, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "updatedAt", array['api_key'] as "secretsConfigured" from saved`)
      .then(([row]) => row),

  delete: async (id: string) => {
    await db.delete(connections).where(eq(connections.id, id));
  },

  linearKeyForIssue: (appId: string, issueId: string) =>
    db
      .execute<{ apiKey: string }>(sql`select s.api_key as "apiKey"
        from issues i
        cross join connection_linear_secrets s
        join connections c on c.id = s.connection_id
        where i.id = ${issueId}::uuid and i.app_id = ${appId}::uuid and c.type = 'linear'
        limit 1`)
      .then(([row]) => row?.apiKey),
};
