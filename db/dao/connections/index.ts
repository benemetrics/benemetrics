import { db } from "db";
import {
  connectionJiraConfig,
  connectionJiraSecrets,
  connectionLinearSecrets,
  connections,
} from "db/schema/connections";
import { issues } from "db/schema/issues";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { whereNotNull } from "db/utils";
import { openSecret, sealSecret } from "db/secret-box";

export type ConnectionRow = {
  id: string;
  name: string;
  type: "linear" | "jira";
  updatedAt: string;
  secretsConfigured: string[];
  siteUrl?: string;
  email?: string;
};

type NewConnection =
  | { name: string; type: "linear"; apiKey: string }
  | {
      name: string;
      type: "jira";
      siteUrl: string;
      email: string;
      apiToken: string;
    };

type JiraSettings = {
  siteUrl: string;
  email: string;
  apiToken: string;
};

export const connectionDAO = {
  create: (data: NewConnection) => {
    const saved = db
      .$with("saved")
      .as(db.insert(connections).values({ name: data.name, type: data.type }).onConflictDoNothing().returning());
    if (data.type === "linear") {
      const secret = db
        .$with("secret")
        .as(
          db
            .insert(connectionLinearSecrets)
            .select(
              db
                .select({ connectionId: saved.id, apiKey: sql<string>`${sealSecret(data.apiKey)}`.as("api_key") })
                .from(saved),
            )
            .returning(),
        );
      return db
        .with(saved, secret)
        .select()
        .from(saved)
        .then(([row]) => row && { ...row, secretsConfigured: ["api_key"] });
    }
    const config = db
      .$with("config")
      .as(
        db
          .insert(connectionJiraConfig)
          .select(
            db
              .select({
                connectionId: saved.id,
                siteUrl: sql<string>`${data.siteUrl}`.as("site_url"),
                email: sql<string>`${data.email}`.as("email"),
              })
              .from(saved),
          )
          .returning(),
      );
    const secret = db
      .$with("secret")
      .as(
        db
          .insert(connectionJiraSecrets)
          .select(
            db
              .select({ connectionId: saved.id, apiToken: sql<string>`${sealSecret(data.apiToken)}`.as("api_token") })
              .from(saved),
          )
          .returning(),
      );
    return db
      .with(saved, config, secret)
      .select()
      .from(saved)
      .then(([row]) => row && { ...row, secretsConfigured: ["api_token"] });
  },

  list: (after?: string, limit?: number): Promise<ConnectionRow[]> =>
    db
      .select({
        id: connections.id,
        name: connections.name,
        type: connections.type,
        updatedAt: connections.updatedAt,
        siteUrl: connectionJiraConfig.siteUrl,
        email: connectionJiraConfig.email,
      })
      .from(connections)
      .leftJoin(connectionJiraConfig, eq(connectionJiraConfig.connectionId, connections.id))
      .where(whereNotNull(lt, connections.id, after))
      .orderBy(desc(connections.id))
      .limit(cursorLimit(limit))
      .then((rows) =>
        rows.map(({ siteUrl, email, ...row }) =>
          row.type === "jira"
            ? { ...row, siteUrl: siteUrl!, email: email!, secretsConfigured: ["api_token"] }
            : { ...row, secretsConfigured: ["api_key"] },
        ),
      ),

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
      .then(([row]) => row && { ...row, secretsConfigured: [row.type === "jira" ? "api_token" : "api_key"] });
  },

  updateJira: (id: string, data: JiraSettings) => {
    const saved = db
      .$with("saved")
      .as(
        db
          .update(connections)
          .set({ name: connections.name })
          .where(and(eq(connections.id, id), eq(connections.type, "jira")))
          .returning(),
      );
    const config = db
      .$with("config")
      .as(
        db
          .update(connectionJiraConfig)
          .set({
            siteUrl: data.siteUrl,
            email: data.email,
          })
          .where(inArray(connectionJiraConfig.connectionId, db.select({ id: saved.id }).from(saved)))
          .returning(),
      );
    const secret = db
      .$with("secret")
      .as(
        db
          .update(connectionJiraSecrets)
          .set({ apiToken: sealSecret(data.apiToken) })
          .where(inArray(connectionJiraSecrets.connectionId, db.select({ id: saved.id }).from(saved)))
          .returning(),
      );
    return db
      .with(saved, config, secret)
      .select()
      .from(saved)
      .then(([row]) => row && { ...row, secretsConfigured: ["api_token"] });
  },

  delete: async (id: string) => {
    await db.delete(connections).where(eq(connections.id, id));
  },

  tracker: () =>
    db
      .select({
        type: connections.type,
        siteUrl: connectionJiraConfig.siteUrl,
      })
      .from(connections)
      .leftJoin(connectionJiraConfig, eq(connectionJiraConfig.connectionId, connections.id))
      .limit(1)
      .then(([row]) =>
        row &&
        (row.type === "jira"
          ? { type: "jira" as const, siteUrl: row.siteUrl! }
          : { type: "linear" as const }),
      ),

  trackerSecret: () =>
    db
      .select({
        type: connections.type,
        apiKey: connectionLinearSecrets.apiKey,
        siteUrl: connectionJiraConfig.siteUrl,
        email: connectionJiraConfig.email,
        apiToken: connectionJiraSecrets.apiToken,
      })
      .from(connections)
      .leftJoin(connectionLinearSecrets, eq(connectionLinearSecrets.connectionId, connections.id))
      .leftJoin(connectionJiraConfig, eq(connectionJiraConfig.connectionId, connections.id))
      .leftJoin(connectionJiraSecrets, eq(connectionJiraSecrets.connectionId, connections.id))
      .limit(1)
      .then(([row]) =>
        row &&
        (row.type === "jira"
          ? {
              type: "jira" as const,
              siteUrl: row.siteUrl!,
              email: row.email!,
              apiToken: openSecret(row.apiToken!),
            }
          : { type: "linear" as const, apiKey: openSecret(row.apiKey!) }),
      ),

  trackerForIssue: (appId: string, issueId: string) =>
    db
      .select({
        type: connections.type,
        apiKey: connectionLinearSecrets.apiKey,
        siteUrl: connectionJiraConfig.siteUrl,
        email: connectionJiraConfig.email,
        apiToken: connectionJiraSecrets.apiToken,
      })
      .from(issues)
      .crossJoin(connections)
      .leftJoin(connectionLinearSecrets, eq(connectionLinearSecrets.connectionId, connections.id))
      .leftJoin(connectionJiraConfig, eq(connectionJiraConfig.connectionId, connections.id))
      .leftJoin(connectionJiraSecrets, eq(connectionJiraSecrets.connectionId, connections.id))
      .where(and(eq(issues.id, issueId), eq(issues.appId, appId)))
      .limit(1)
      .then(([row]) =>
        row &&
        (row.type === "jira"
          ? {
              type: "jira" as const,
              siteUrl: row.siteUrl!,
              email: row.email!,
              apiToken: openSecret(row.apiToken!),
            }
          : { type: "linear" as const, apiKey: openSecret(row.apiKey!) }),
      ),
};
