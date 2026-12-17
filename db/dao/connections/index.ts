import { db } from "db";
import { connectionLinearSecrets, connections } from "db/schema/connections";
import { issues } from "db/schema/issues";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { whereNotNull } from "db/utils";
import { openSecret, sealSecret } from "db/secret-box";

export type ConnectionRow = {
  id: string;
  name: string;
  type: "linear";
  updatedAt: string;
  secretsConfigured: string[];
};

export const connectionDAO = {
  create: ({ name, apiKey }: { name: string; apiKey: string }) => {
    const saved = db
      .$with("saved")
      .as(db.insert(connections).values({ name, type: "linear" }).onConflictDoNothing().returning());
    const secret = db
      .$with("secret")
      .as(
        db
          .insert(connectionLinearSecrets)
          .select(db.select({ connectionId: saved.id, apiKey: sql<string>`${sealSecret(apiKey)}`.as("api_key") }).from(saved))
          .returning(),
      );
    return db
      .with(saved, secret)
      .select()
      .from(saved)
      .then(([row]) => row && { ...row, secretsConfigured: ["api_key"] });
  },

  list: (after?: string, limit?: number) =>
    db
      .select()
      .from(connections)
      .where(whereNotNull(lt, connections.id, after))
      .orderBy(desc(connections.id))
      .limit(cursorLimit(limit))
      .then((rows) => rows.map((row) => ({ ...row, secretsConfigured: ["api_key"] }))),

  update: (id: string, data: { name?: string; apiKey?: string }) => {
    const saved = db
      .$with("saved")
      .as(
        db
          .update(connections)
          .set({ name: data.name ?? connections.name })
          .where(eq(connections.id, id))
          .returning(),
      );
    const secret = db
      .$with("secret")
      .as(
        db
          .update(connectionLinearSecrets)
          .set({ apiKey: data.apiKey ? sealSecret(data.apiKey) : connectionLinearSecrets.apiKey })
          .where(inArray(connectionLinearSecrets.connectionId, db.select({ id: saved.id }).from(saved)))
          .returning(),
      );
    return db
      .with(saved, secret)
      .select()
      .from(saved)
      .then(([row]) => row && { ...row, secretsConfigured: ["api_key"] });
  },

  delete: async (id: string) => {
    await db.delete(connections).where(eq(connections.id, id));
  },

  linearKeyForIssue: (appId: string, issueId: string) =>
    db
      .select({ apiKey: connectionLinearSecrets.apiKey })
      .from(issues)
      .innerJoin(connections, eq(connections.type, "linear"))
      .innerJoin(connectionLinearSecrets, eq(connectionLinearSecrets.connectionId, connections.id))
      .where(and(eq(issues.id, issueId), eq(issues.appId, appId)))
      .limit(1)
      .then(([row]) => row && openSecret(row.apiKey)),
};
