import { beforeEach, describe, expect, it } from "bun:test";
import { db } from "db";
import { eq } from "drizzle-orm";
import { alertConnectionDAO } from "db/dao/alerts/connections";
import { alertChannels } from "db/schema/alerts";
import { alertConnections } from "db/schema/alert-connections";
import { projectDAO } from "db/dao/projects";
import { violatedConstraint } from "db/pg-errors";
import { openSecret } from "db/secret-box";

beforeEach(async () => {
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  await db.delete(alertChannels);
  await db.delete(alertConnections);
});

const email = {
  name: "SMTP",
  type: "email" as const,
  config: { host: "smtp.example.com", port: 587, user: "alerts" },
  secrets: { password: "pw-secret" },
};

describe("alertConnectionDAO", () => {
  it("creates a connection and reports its secrets without returning them", async () => {
    const row = await alertConnectionDAO.create(email);

    expect(row).toMatchObject({ name: "SMTP", type: "email", config: email.config, secretsConfigured: ["password"] });
    for (const read of [row, await alertConnectionDAO.list({}), await alertConnectionDAO.options({})])
      expect(JSON.stringify(read)).not.toContain("pw-secret");
  });

  it("stores each secret sealed, as its JSON", async () => {
    const row = await alertConnectionDAO.create({
      name: "Hook",
      type: "webhook",
      config: {},
      secrets: { url: "https://h/1", headers: { Authorization: "Bearer x" } },
    });
    const [stored] = await db.select().from(alertConnections).where(eq(alertConnections.id, row.id));
    const secrets = stored!.secrets as Record<string, string>;

    expect(secrets.url).not.toContain("https://h/1");
    expect(JSON.parse(openSecret(secrets.url!))).toBe("https://h/1");
    expect(JSON.parse(openSecret(secrets.headers!))).toEqual({ Authorization: "Bearer x" });
  });

  it("lists newest first by page, and options carry only id, name and type", async () => {
    const first = await alertConnectionDAO.create(email);
    const second = await alertConnectionDAO.create({ ...email, name: "Second" });

    expect((await alertConnectionDAO.list({})).map(({ id }) => id)).toEqual([second.id, first.id]);
    expect((await alertConnectionDAO.list({ cursor: second.id })).map(({ id }) => id)).toEqual([first.id]);
    expect((await alertConnectionDAO.options({}))[0]).toEqual({ id: second.id, name: "Second", type: "email" });
  });

  it("merges config, keeps omitted secrets and clears a secret given as an empty string", async () => {
    const { id } = await alertConnectionDAO.create(email);

    expect(await alertConnectionDAO.update(id, "email", { config: { port: 25 } })).toMatchObject({
      config: { host: "smtp.example.com", port: 25, user: "alerts" },
      secretsConfigured: ["password"],
    });
    expect(await alertConnectionDAO.update(id, "email", { secrets: { password: "" } })).toMatchObject({
      secretsConfigured: [],
    });
    expect(await alertConnectionDAO.update(id, "email", { name: "Renamed" })).toMatchObject({ name: "Renamed" });
  });

  it("updates only a row of the given type", async () => {
    const { id } = await alertConnectionDAO.create(email);

    expect(await alertConnectionDAO.update(id, "slack", { name: "x" })).toBeUndefined();
    expect(await alertConnectionDAO.update(crypto.randomUUID(), "email", { name: "x" })).toBeUndefined();
  });

  it("keeps both of two concurrent secret updates", async () => {
    const { id } = await alertConnectionDAO.create({
      name: "Ops",
      type: "victorops",
      config: {},
      secrets: { api_key: "a", routing_key: "r" },
    });

    await Promise.all([
      alertConnectionDAO.update(id, "victorops", { secrets: { api_key: "a2" } }),
      alertConnectionDAO.update(id, "victorops", { secrets: { routing_key: "r2" } }),
    ]);
    const [stored] = await db.select().from(alertConnections).where(eq(alertConnections.id, id));
    const secrets = stored!.secrets as Record<string, string>;

    expect(JSON.parse(openSecret(secrets.api_key!))).toBe("a2");
    expect(JSON.parse(openSecret(secrets.routing_key!))).toBe("r2");
  });

  it("deletes a connection, ignores one already gone, and refuses one a channel uses", async () => {
    const { id } = await alertConnectionDAO.create(email);
    const { id: projectId } = await projectDAO.create({ name: "p" });
    await db.insert(alertChannels).values({ name: "c", type: "email", projectId, connectionId: id });

    expect(violatedConstraint(await alertConnectionDAO.delete(id).catch((err) => err), "23001")).toBeDefined();

    await db.delete(alertChannels);
    await alertConnectionDAO.delete(id);
    await alertConnectionDAO.delete(id);
    expect(await alertConnectionDAO.list({})).toEqual([]);
  });
});
