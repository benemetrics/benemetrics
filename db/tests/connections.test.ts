import { beforeEach, describe, expect, it } from "bun:test";
import { db } from "db";
import { eq } from "drizzle-orm";
import { connectionDAO } from "db/dao/connections";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { connections, connectionLinearSecrets } from "db/schema/connections";
import { issues } from "db/schema/issues";

beforeEach(async () => {
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  await db.delete(connections);
});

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
    const row = await connectionDAO.create({ name: "Linear", apiKey: "lin_api_x" });

    expect(row).toMatchObject({ name: "Linear", type: "linear", secretsConfigured: ["api_key"] });
    expect(JSON.stringify(row)).not.toContain("lin_api_x");
    expect(JSON.stringify(await connectionDAO.list())).not.toContain("lin_api_x");
  });

  it("stores the key sealed, never as text", async () => {
    const row = (await connectionDAO.create({ name: "Linear", apiKey: "lin_api_secret" }))!;
    const [stored] = await db.select().from(connectionLinearSecrets).where(eq(connectionLinearSecrets.connectionId, row.id));
    expect(stored!.apiKey).not.toContain("lin_api_secret");

    await connectionDAO.update(row.id, { apiKey: "lin_api_other" });
    const [updated] = await db.select().from(connectionLinearSecrets).where(eq(connectionLinearSecrets.connectionId, row.id));
    expect(updated!.apiKey).not.toContain("lin_api_other");
    expect(updated!.apiKey).not.toBe(stored!.apiKey);
  });

  it("allows one Linear connection", async () => {
    await connectionDAO.create({ name: "Linear", apiKey: "k1" });

    expect(await connectionDAO.create({ name: "Other", apiKey: "k2" })).toBeUndefined();
    expect(await connectionDAO.list()).toHaveLength(1);
  });

  it("lists at most 200 at a time and nothing after the last row", async () => {
    const row = (await connectionDAO.create({ name: "Linear", apiKey: "k" }))!;

    expect(await connectionDAO.list(undefined, 500)).toHaveLength(1);
    expect(await connectionDAO.list(row.id)).toEqual([]);
  });

  it("replaces the key and renames", async () => {
    const { appId, issueId } = await anIssue();
    const row = (await connectionDAO.create({ name: "Linear", apiKey: "old" }))!;

    await connectionDAO.update(row.id, { apiKey: "new" });
    expect(await connectionDAO.linearKeyForIssue(appId, issueId)).toBe("new");

    const renamed = await connectionDAO.update(row.id, { name: "Ops" });
    expect(renamed?.name).toBe("Ops");
    expect(JSON.stringify(renamed)).not.toContain("new");
    expect(await connectionDAO.linearKeyForIssue(appId, issueId)).toBe("new");

    expect(await connectionDAO.update(crypto.randomUUID(), { name: "x" })).toBeUndefined();
  });

  it("deletes, twice without error", async () => {
    const row = (await connectionDAO.create({ name: "Linear", apiKey: "k" }))!;

    await connectionDAO.delete(row.id);
    await connectionDAO.delete(row.id);

    expect(await connectionDAO.list()).toEqual([]);
    expect(await db.select().from(connectionLinearSecrets)).toEqual([]);
  });

  it("gives the key only for an issue of the app", async () => {
    const { appId, issueId } = await anIssue();
    const other = await anIssue();
    const row = (await connectionDAO.create({ name: "Linear", apiKey: "k" }))!;

    expect(await connectionDAO.linearKeyForIssue(appId, issueId)).toBe("k");
    expect(await connectionDAO.linearKeyForIssue(other.appId, issueId)).toBeUndefined();
    expect(await connectionDAO.linearKeyForIssue(appId, crypto.randomUUID())).toBeUndefined();

    await connectionDAO.delete(row.id);
    expect(await connectionDAO.linearKeyForIssue(appId, issueId)).toBeUndefined();
  });
});
