import { db } from "db";
import { isNotNull, sql } from "drizzle-orm";
import { aiConnection } from "db/schema/ai";
import { openSecret, sealSecret } from "db/secret-box";

export type AiConnection = { baseUrl: string; model: string; keyConfigured: boolean };

export const aiConnectionDAO = {
  find: (): Promise<AiConnection | undefined> =>
    db
      .select({
        baseUrl: aiConnection.baseUrl,
        model: aiConnection.model,
        keyConfigured: sql<boolean>`${isNotNull(aiConnection.apiKey)}`,
      })
      .from(aiConnection)
      .then(([row]) => row),

  findWithKey: (): Promise<{ baseUrl: string; model: string; apiKey: string | null } | undefined> =>
    db
      .select({
        baseUrl: aiConnection.baseUrl,
        model: aiConnection.model,
        apiKey: aiConnection.apiKey,
      })
      .from(aiConnection)
      .then(([row]) => row && { ...row, apiKey: row.apiKey && openSecret(row.apiKey) }),

  set: (data: { baseUrl: string; model: string; apiKey?: string }): Promise<AiConnection> => {
    const apiKey = {
      apiKey:
        data.apiKey === undefined
          ? sql`case when ${aiConnection.baseUrl} = ${data.baseUrl} then ${aiConnection.apiKey} end`
          : data.apiKey === "" ? null : sealSecret(data.apiKey),
    };
    return db
      .insert(aiConnection)
      .values({
        baseUrl: data.baseUrl,
        model: data.model,
        apiKey: data.apiKey ? sealSecret(data.apiKey) : null,
      })
      .onConflictDoUpdate({
        target: aiConnection.id,
        set: { baseUrl: data.baseUrl, model: data.model, ...apiKey },
      })
      .returning({
        baseUrl: aiConnection.baseUrl,
        model: aiConnection.model,
        keyConfigured: sql<boolean>`${isNotNull(aiConnection.apiKey)}`,
      })
      .then(([row]) => row!);
  },

  delete: async () => {
    await db.delete(aiConnection);
  },
};
