import { db } from "db";
import { channelTables } from "db/schema/alert-channel-types";
import {
  eq, inArray, ne, sql,
  type SQL, type Subquery,
} from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { alertChannelKeys } from "../../../shared/alert-connections";

const kinds = Object.entries(alertChannelKeys);

/**
 * The statements that store a channel's own fields, next to the `saved`
 * channel row they follow: each type's table is touched only for its type,
 * and a channel that left a type drops that type's row. `config` reads back
 * what the type tables hold for `saved`.
 */
export function channelConfigWrites(
  saved: Subquery & { id: AnyPgColumn; type: AnyPgColumn },
  input: Record<string, unknown>,
) {
  const json = sql`${JSON.stringify(input)}::text::jsonb`;
  const written: SQL[] = [];
  const writes = kinds.flatMap(([kind, columns]) => {
    const table = channelTables[kind as keyof typeof channelTables] as PgTable & { channelId: AnyPgColumn };
    const config = db.$with(`${kind}_config`).as(
      db
        .insert(table)
        .select(
          db
            .select({
              channelId: saved.id,
              ...Object.fromEntries(
                columns.map((column) => [
                  column,
                  sql`(jsonb_populate_record(null::${table}, ${json})).${sql.identifier(column)}`.as(column),
                ]),
              ),
            })
            .from(saved)
            .where(eq(saved.type, kind)) as never,
        )
        .onConflictDoUpdate({
          target: table.channelId,
          set: columns.length
            ? Object.fromEntries(
                columns.map((column) => [
                  column,
                  sql`case when ${json} ? ${column} then excluded.${sql.identifier(column)} else ${table}.${sql.identifier(column)} end`,
                ]),
              )
            : { channelId: sql`excluded.channel_id` },
        })
        .returning(),
    );
    written.push(
      sql`when ${kind} then coalesce(${db.select({ config: sql`jsonb_strip_nulls(to_jsonb(${config}) - 'channel_id')` }).from(config)}, '{}'::jsonb)`,
    );
    const old = db.$with(`${kind}_old`).as(
      db
        .delete(table)
        .where(inArray(table.channelId, db.select({ id: saved.id }).from(saved).where(ne(saved.type, kind))))
        .returning({ id: table.channelId }),
    );
    return [config, old];
  });
  return {
    writes,
    config: sql<Record<string, unknown>>`case ${saved.type} ${sql.join(written, sql` `)} else '{}'::jsonb end`,
  };
}
