import { beforeEach, describe, expect, it } from "bun:test";
import { db } from "db";
import { eq } from "drizzle-orm";
import { connectionDAO } from "db/dao/connections";
import { projectDAO } from "db/dao/projects";
import { projectTrackerLinkDAO } from "db/dao/project-tracker-links";
import { connections, projectTrackerLinks } from "db/schema/connections";
import { projects } from "db/schema/project";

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

describe("projectTrackerLinkDAO", () => {
  it("links a project, reads the link back and replaces it", async () => {
    const { id } = await projectDAO.create({ name: "p" });
    await connectionDAO.create(jira);

    expect(await projectTrackerLinkDAO.get(id)).toBeUndefined();
    expect(
      await projectTrackerLinkDAO.put(id, { externalId: "10000", externalKey: "OPS", issueTypeId: "10004" }),
    ).toEqual({ externalId: "10000", externalKey: "OPS", issueTypeId: "10004" });
    expect(await projectTrackerLinkDAO.get(id)).toEqual({
      externalId: "10000",
      externalKey: "OPS",
      issueTypeId: "10004",
    });

    await projectTrackerLinkDAO.put(id, { externalId: "20000", externalKey: "DEV" });
    expect(await projectTrackerLinkDAO.get(id)).toEqual({ externalId: "20000", externalKey: "DEV", issueTypeId: null });
    expect(await db.select().from(projectTrackerLinks)).toHaveLength(1);
  });

  it("links nothing without a connection or for an unknown project", async () => {
    const { id } = await projectDAO.create({ name: "p" });

    expect(await projectTrackerLinkDAO.put(id, { externalId: "1", externalKey: "A" })).toBeUndefined();

    await connectionDAO.create(jira);
    expect(
      await projectTrackerLinkDAO.put(crypto.randomUUID(), { externalId: "1", externalKey: "A" }),
    ).toBeUndefined();
    expect(await db.select().from(projectTrackerLinks)).toEqual([]);
  });

  it("unlinks, twice without error", async () => {
    const { id } = await projectDAO.create({ name: "p" });
    await connectionDAO.create(jira);
    await projectTrackerLinkDAO.put(id, { externalId: "10000", externalKey: "OPS" });

    await projectTrackerLinkDAO.delete(id);
    await projectTrackerLinkDAO.delete(id);

    expect(await projectTrackerLinkDAO.get(id)).toBeUndefined();
  });

  it("loses every link with the connection, so a switch to Linear starts clean", async () => {
    const { id } = await projectDAO.create({ name: "p" });
    const row = (await connectionDAO.create(jira))!;
    await projectTrackerLinkDAO.put(id, { externalId: "10000", externalKey: "OPS" });

    await connectionDAO.delete(row.id);
    await connectionDAO.create({ name: "Linear", type: "linear", apiKey: "k" });

    expect(await db.select().from(projectTrackerLinks)).toEqual([]);
    expect(await projectTrackerLinkDAO.get(id)).toBeUndefined();
  });

  it("loses the link with the project", async () => {
    const { id } = await projectDAO.create({ name: "p" });
    await connectionDAO.create(jira);
    await projectTrackerLinkDAO.put(id, { externalId: "10000", externalKey: "OPS" });

    await db.delete(projects).where(eq(projects.id, id));

    expect(await db.select().from(projectTrackerLinks)).toEqual([]);
  });
});
