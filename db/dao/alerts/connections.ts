import { db } from "db";
import { alertConnections } from "db/schema/alert-connections";
import {
  and, desc, eq, lt,
  sql,
} from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { whereNotNull } from "db/utils";
import { sealSecret } from "db/secret-box";
import type { AlertChannelType } from "backend/protocol/alerting";

export type AlertConnectionRow = {
  id: string;
  name: string;
  type: AlertChannelType;
  config: Record<string, unknown>;
  secretsConfigured: string[];
  updatedAt: string;
};

export const alertConnectionDAO = {
  create: (data: {
    name: string;
    type: AlertChannelType;
    config: Record<string, unknown>;
    secrets: Record<string, unknown>;
  }): Promise<AlertConnectionRow> =>
    db
      .insert(alertConnections)
      .values({
        name: data.name,
        type: data.type,
        config: data.config,
        secrets: Object.fromEntries(
          Object.entries(data.secrets)
            .filter(([, value]) => value !== "")
            .map(([key, value]) => [key, sealSecret(JSON.stringify(value))]),
        ),
      })
      .returning()
      .then(([row]) => {
        const { secrets, ...rest } = row!;
        return { ...rest, secretsConfigured: Object.keys(secrets) };
      }),

  list: (page: { cursor?: string; limit?: number }): Promise<AlertConnectionRow[]> =>
    db
      .select()
      .from(alertConnections)
      .where(whereNotNull(lt, alertConnections.id, page.cursor))
      .orderBy(desc(alertConnections.id))
      .limit(cursorLimit(page.limit))
      .then((rows) =>
        rows.map(({ secrets, ...row }) => ({ ...row, secretsConfigured: Object.keys(secrets) })),
      ),

  options: (page: { cursor?: string; limit?: number }) =>
    db
      .select({ id: alertConnections.id, name: alertConnections.name, type: alertConnections.type })
      .from(alertConnections)
      .where(whereNotNull(lt, alertConnections.id, page.cursor))
      .orderBy(desc(alertConnections.id))
      .limit(cursorLimit(page.limit)),

  update: (
    id: string,
    type: AlertChannelType,
    data: { name?: string; config?: Record<string, unknown>; secrets?: Record<string, unknown> },
  ): Promise<AlertConnectionRow | undefined> => {
    const entries = Object.entries(data.secrets ?? {});
    const cleared = entries.filter(([, value]) => value === "").map(([key]) => sql`${key}`);
    const sealed = Object.fromEntries(
      entries.filter(([, value]) => value !== "").map(([key, value]) => [key, sealSecret(JSON.stringify(value))]),
    );
    return db
      .update(alertConnections)
      .set({
        name: data.name ?? alertConnections.name,
        config: sql`${alertConnections.config} || ${JSON.stringify(data.config ?? {})}::text::jsonb`,
        secrets: sql`(${alertConnections.secrets} || ${JSON.stringify(sealed)}::text::jsonb) - array[${sql.join(cleared, sql`, `)}]::text[]`,
      })
      .where(and(eq(alertConnections.id, id), eq(alertConnections.type, type)))
      .returning()
      .then(([row]) => {
        if (!row) return undefined;
        const { secrets, ...rest } = row;
        return { ...rest, secretsConfigured: Object.keys(secrets) };
      });
  },

  delete: async (id: string) => {
    await db.delete(alertConnections).where(eq(alertConnections.id, id));
  },
};
