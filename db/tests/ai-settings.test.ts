import { describe, expect, it } from "bun:test";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { appAiSettingsDAO } from "db/dao/ai/settings";
import { violatedConstraint } from "db/pg-errors";
import { db } from "db";
import { eq } from "drizzle-orm";
import { appAiSettings } from "db/schema/ai";

const projectId = async () => (await projectDAO.create({ name: "p" })).id;

const appOf = async (project: string) =>
  (await appDAO.create({ projectId: project, name: "a", platform: "backend" }))!;

describe("app_ai_settings source columns", () => {
  it("a row inserted without send_source defaults to true with null repo columns", async () => {
    const app = await appOf(await projectId());
    await db.insert(appAiSettings).values({ appId: app.id });
    const [row] = await db.select().from(appAiSettings).where(eq(appAiSettings.appId, app.id));
    expect(row!.sendSource).toBe(true);
    expect(row!.repoUrl).toBeNull();
    expect(row!.repoBranch).toBeNull();
  });
});

const source = { repoUrl: null, repoBranch: null, sendSource: true };

describe("appAiSettingsDAO", () => {
  it("finds both values null for an app with no settings", async () => {
    const app = await appOf(await projectId());
    expect(await appAiSettingsDAO.find(app.id)).toEqual({
      dailyLimit: null,
      autoMinRate: null,
      ...source,
    });
  });

  it("saves the settings, repeats without change, and overwrites a rate with null", async () => {
    const app = await appOf(await projectId());
    const saved = { dailyLimit: 5, autoMinRate: 2, ...source };
    expect(await appAiSettingsDAO.set(app.id, saved)).toEqual(saved);
    expect(await appAiSettingsDAO.set(app.id, saved)).toEqual(saved);
    expect(await appAiSettingsDAO.find(app.id)).toEqual(saved);
    expect(
      await appAiSettingsDAO.set(app.id, { ...source, dailyLimit: 5, autoMinRate: null }),
    ).toEqual({ ...source, dailyLimit: 5, autoMinRate: null });
  });

  it("overwrites the repo fields and the switch, and a second identical set changes nothing", async () => {
    const app = await appOf(await projectId());
    const saved = { dailyLimit: 5, autoMinRate: null, repoUrl: "https://github.com/acme/shop", repoBranch: "main", sendSource: false };
    expect(await appAiSettingsDAO.set(app.id, saved)).toEqual(saved);
    expect(await appAiSettingsDAO.set(app.id, saved)).toEqual(saved);
    expect(await appAiSettingsDAO.find(app.id)).toEqual(saved);
    expect(await appAiSettingsDAO.set(app.id, { ...saved, repoUrl: null, repoBranch: null, sendSource: true })).toEqual({ ...saved, repoUrl: null, repoBranch: null, sendSource: true });
  });

  it("refuses a rate without a limit", async () => {
    const app = await appOf(await projectId());
    const error = await appAiSettingsDAO
      .set(app.id, { ...source, dailyLimit: null, autoMinRate: 2 })
      .catch((cause: unknown) => cause);
    expect(violatedConstraint(error, "23514")).toBe(
      "app_ai_settings_rate_needs_limit",
    );
  });

  it("saves nothing for an app that was deleted", async () => {
    const project = await projectId();
    const app = await appOf(project);
    await appDAO.delete(app.id, project);
    expect(
      await appAiSettingsDAO.set(app.id, { ...source, dailyLimit: 1, autoMinRate: null }),
    ).toBeUndefined();
  });

  it("lists the apps with a rate in app id order, after a cursor", async () => {
    const project = await projectId();
    const apps = [await appOf(project), await appOf(project), await appOf(project)];
    const plain = await appOf(project);
    await appAiSettingsDAO.set(plain.id, { ...source, dailyLimit: 3, autoMinRate: null });
    for (const [index, app] of apps.entries())
      await appAiSettingsDAO.set(app.id, { ...source, dailyLimit: 10, autoMinRate: index + 1 });
    const ids = apps.map((app) => app.id).sort();
    const listed = (await appAiSettingsDAO.listAuto()).filter((row) =>
      ids.includes(row.appId),
    );
    expect(listed.map((row) => row.appId)).toEqual(ids);
    expect(listed.every((row) => row.projectId === project && row.remaining === 10)).toBe(true);
    const after = (await appAiSettingsDAO.listAuto(ids[0]!)).map((row) => row.appId);
    expect(after).not.toContain(ids[0]!);
    expect(after).toContain(ids[1]!);
    expect(after).not.toContain(plain.id);
  });
});
