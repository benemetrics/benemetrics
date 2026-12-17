import { beforeEach, describe, expect, it } from "bun:test";
import { db } from "db";
import { eq } from "drizzle-orm";
import { connectionDAO } from "db/dao/connections";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import {
  connectionJiraConfig,
  connectionJiraSecrets,
  connectionLinearSecrets,
  connections,
} from "db/schema/connections";
import { issues } from "db/schema/issues";

beforeEach(async () => {
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  await db.delete(connections);
});

const jira = {
  name: "Jira",
  type: "jira" as const,
  siteUrl: "https://acme.atlassian.net",
  email: "ops@acme.com",
  apiToken: "jira-token-secret",
};

async function anIssue() {
  const { id: projectId } = await projectDAO.create({ name: "p" });
  const app = (await appDAO.create({ projectId, name: "a", platform: "service" }))!;
  const [issue] = await db
    .insert(issues)
    .values({ appId: app.id, fingerprint: "fp", lastSeen: new Date().toISOString() })
    .returning({ id: issues.id });
  return { appId: app.id, issueId: issue!.id };
}

describe("connectionDAO", () => {
  it("creates a Linear connection and reports its secret without returning it", async () => {
    const row = await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "lin_api_x" });

    expect(row).toMatchObject({ name: "Linear", type: "linear", secretsConfigured: ["api_key"] });
    expect(JSON.stringify(row)).not.toContain("lin_api_x");
    expect(JSON.stringify(await connectionDAO.list())).not.toContain("lin_api_x");
  });

  it("stores the key sealed, never as text", async () => {
    const row = (await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "lin_api_secret" }))!;
    const [stored] = await db.select().from(connectionLinearSecrets).where(eq(connectionLinearSecrets.connectionId, row.id));
    expect(stored!.apiKey).not.toContain("lin_api_secret");

    await connectionDAO.update(row.id, { apiKey: "lin_api_other" });
    const [updated] = await db.select().from(connectionLinearSecrets).where(eq(connectionLinearSecrets.connectionId, row.id));
    expect(updated!.apiKey).not.toContain("lin_api_other");
    expect(updated!.apiKey).not.toBe(stored!.apiKey);
  });

  it("allows one Linear connection", async () => {
    await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "k1" });

    expect(await connectionDAO.create({ name: "Other", type: "linear", apiKey: "k2" })).toBeUndefined();
    expect(await connectionDAO.list()).toHaveLength(1);
  });

  it("lists at most 200 at a time and nothing after the last row", async () => {
    const row = (await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "k" }))!;

    expect(await connectionDAO.list(undefined, 500)).toHaveLength(1);
    expect(await connectionDAO.list(row.id)).toEqual([]);
  });

  it("replaces the key and renames", async () => {
    const { appId, issueId } = await anIssue();
    const row = (await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "old" }))!;

    await connectionDAO.update(row.id, { apiKey: "new" });
    expect(await connectionDAO.trackerForIssue(appId, issueId)).toEqual({ type: "linear", apiKey: "new" });

    const renamed = await connectionDAO.update(row.id, { name: "Ops" });
    expect(renamed?.name).toBe("Ops");
    expect(JSON.stringify(renamed)).not.toContain("new");
    expect(await connectionDAO.trackerForIssue(appId, issueId)).toEqual({ type: "linear", apiKey: "new" });

    expect(await connectionDAO.update(crypto.randomUUID(), { name: "x" })).toBeUndefined();
  });

  it("deletes, twice without error", async () => {
    const row = (await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "k" }))!;

    await connectionDAO.delete(row.id);
    await connectionDAO.delete(row.id);

    expect(await connectionDAO.list()).toEqual([]);
    expect(await db.select().from(connectionLinearSecrets)).toEqual([]);
  });

  it("gives the key only for an issue of the app", async () => {
    const { appId, issueId } = await anIssue();
    const other = await anIssue();
    const row = (await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "k" }))!;

    expect(await connectionDAO.trackerForIssue(appId, issueId)).toEqual({ type: "linear", apiKey: "k" });
    expect(await connectionDAO.trackerForIssue(other.appId, issueId)).toBeUndefined();
    expect(await connectionDAO.trackerForIssue(appId, crypto.randomUUID())).toBeUndefined();

    await connectionDAO.delete(row.id);
    expect(await connectionDAO.trackerForIssue(appId, issueId)).toBeUndefined();
  });

  it("creates a Jira connection, stores the token sealed and never lists it", async () => {
    const row = (await connectionDAO.create(jira))!;

    expect(row).toMatchObject({ name: "Jira", type: "jira", secretsConfigured: ["api_token"] });
    const [stored] = await db.select().from(connectionJiraSecrets).where(eq(connectionJiraSecrets.connectionId, row.id));
    expect(stored!.apiToken).not.toContain("jira-token-secret");
    const listed = await connectionDAO.list();
    expect(listed[0]).toMatchObject({ siteUrl: jira.siteUrl, email: jira.email });
    expect(JSON.stringify(listed)).not.toContain("jira-token-secret");
  });

  it("replaces the whole Jira configuration and the token", async () => {
    const { appId, issueId } = await anIssue();
    const row = (await connectionDAO.create(jira))!;
    const { name: _name, type: _type, ...next } = {
      ...jira,
      siteUrl: "https://other.atlassian.net",
      email: "dev@other.com",
      apiToken: "second-token",
    };

    const updated = await connectionDAO.updateJira(row.id, next);

    expect(updated).toMatchObject({ id: row.id, type: "jira", secretsConfigured: ["api_token"] });
    expect(JSON.stringify(updated)).not.toContain("second-token");
    expect(await connectionDAO.list()).toMatchObject([
      { id: row.id, siteUrl: "https://other.atlassian.net", email: "dev@other.com" },
    ]);
    expect(await connectionDAO.tracker()).toEqual({
      type: "jira",
      siteUrl: "https://other.atlassian.net",
    });
    expect(await connectionDAO.trackerForIssue(appId, issueId)).toEqual({
      type: "jira",
      siteUrl: "https://other.atlassian.net",
      email: "dev@other.com",
      apiToken: "second-token",
    });
    const [stored] = await db.select().from(connectionJiraSecrets).where(eq(connectionJiraSecrets.connectionId, row.id));
    expect(stored!.apiToken).not.toContain("second-token");
  });

  it("does not apply a Jira configuration to a Linear connection or an unknown id", async () => {
    const linear = (await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "k" }))!;
    const { name: _name, type: _type, ...next } = jira;

    expect(await connectionDAO.updateJira(linear.id, next)).toBeUndefined();
    expect(await connectionDAO.updateJira(crypto.randomUUID(), next)).toBeUndefined();
    expect(await db.select().from(connectionJiraConfig)).toEqual([]);
  });

  it("gives the decrypted credential of the connected tracker", async () => {
    expect(await connectionDAO.trackerSecret()).toBeUndefined();

    const linear = (await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "k" }))!;
    expect(await connectionDAO.trackerSecret()).toEqual({ type: "linear", apiKey: "k" });

    await connectionDAO.delete(linear.id);
    await connectionDAO.create(jira);
    expect(await connectionDAO.trackerSecret()).toEqual({
      type: "jira",
      siteUrl: jira.siteUrl,
      email: jira.email,
      apiToken: "jira-token-secret",
    });
  });

  it("allows one tracker, whichever type comes first", async () => {
    const linear = (await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "k" }))!;
    expect(await connectionDAO.create(jira)).toBeUndefined();

    await connectionDAO.delete(linear.id);
    await connectionDAO.create(jira);
    expect(await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "k" })).toBeUndefined();
    expect(await connectionDAO.list()).toHaveLength(1);
  });

  it("tells which tracker is connected without any secret", async () => {
    expect(await connectionDAO.tracker()).toBeUndefined();

    const linear = (await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "k" }))!;
    expect(await connectionDAO.tracker()).toEqual({ type: "linear" });

    await connectionDAO.delete(linear.id);
    await connectionDAO.create(jira);
    expect(await connectionDAO.tracker()).toEqual({ type: "jira", siteUrl: jira.siteUrl });
  });

  it("gives the Jira access only for an issue of the app", async () => {
    const { appId, issueId } = await anIssue();
    const other = await anIssue();
    await connectionDAO.create(jira);

    expect(await connectionDAO.trackerForIssue(appId, issueId)).toEqual({
      type: "jira",
      siteUrl: jira.siteUrl,
      email: jira.email,
      apiToken: "jira-token-secret",
    });
    expect(await connectionDAO.trackerForIssue(other.appId, issueId)).toBeUndefined();
    expect(await connectionDAO.trackerForIssue(appId, crypto.randomUUID())).toBeUndefined();
  });

  it("removes the Jira config and secret with the connection", async () => {
    const row = (await connectionDAO.create(jira))!;

    await connectionDAO.delete(row.id);

    expect(await db.select().from(connectionJiraConfig)).toEqual([]);
    expect(await db.select().from(connectionJiraSecrets)).toEqual([]);
  });
});
