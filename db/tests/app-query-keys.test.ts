import { describe, expect, it } from "bun:test";
import { db } from "db";
import type { Platform } from "shared/apps";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { appQueryKeyDAO } from "db/dao/app-query-keys";
import { appQueryKeys } from "db/schema/app-query-keys";
import { eq } from "drizzle-orm";

const appOf = async (platform: Platform = "service") => {
  const project = await projectDAO.create({ name: "p" });
  const app = (await appDAO.create({
    projectId: project.id,
    name: "a",
    platform,
  }))!;
  return { projectId: project.id, appId: app.id };
};

const hash = (token: string) => Bun.SHA256.hash(token, "hex");

describe("appQueryKeyDAO", () => {
  it("rotate creates a key for an active app and returns the raw token once", async () => {
    const { appId } = await appOf();
    const key = (await appQueryKeyDAO.rotate(appId))!;
    expect(key.token).toMatch(/^bmq_[0-9a-f]{32}$/);
    expect(key.tokenPrefix).toBe(key.token.slice(0, 8));
    expect(key.lastUsedAt).toBeNull();
    const [row] = await db
      .select()
      .from(appQueryKeys)
      .where(eq(appQueryKeys.appId, appId));
    expect(row!.tokenHash).toBe(hash(key.token));
    expect(JSON.stringify(row)).not.toContain(key.token);
  });

  it("rotate replaces the previous key", async () => {
    const { appId } = await appOf();
    const first = (await appQueryKeyDAO.rotate(appId))!;
    expect(first.oldTokenHash).toBeNull();
    const second = (await appQueryKeyDAO.rotate(appId))!;
    expect(second.oldTokenHash).toBe(hash(first.token));
    expect(await appQueryKeyDAO.authenticate(hash(first.token))).toBeUndefined();
    expect(await appQueryKeyDAO.authenticate(hash(second.token))).toBeDefined();
  });

  it("rotate is undefined for an inactive app or an unknown app", async () => {
    const { appId, projectId } = await appOf();
    expect(await appQueryKeyDAO.rotate(crypto.randomUUID())).toBeUndefined();
    await appDAO.delete(appId, projectId);
    expect(await appQueryKeyDAO.rotate(appId)).toBeUndefined();
  });

  it("authenticate returns the app and its project, and stamps lastUsedAt", async () => {
    const { appId, projectId } = await appOf();
    const key = (await appQueryKeyDAO.rotate(appId))!;
    expect(await appQueryKeyDAO.find(appId)).toEqual({
      tokenPrefix: key.tokenPrefix,
      lastUsedAt: null,
    });
    expect(await appQueryKeyDAO.authenticate(hash(key.token))).toEqual({
      appId,
      projectId,
    });
    const found = (await appQueryKeyDAO.find(appId))!;
    expect(found.lastUsedAt).not.toBeNull();
    expect(Date.now() - Date.parse(found.lastUsedAt!)).toBeLessThan(120_000);
  });

  it("authenticate is undefined after revoke, after the app is deleted, and after the project is deleted", async () => {
    const revoked = await appOf();
    const revokedKey = (await appQueryKeyDAO.rotate(revoked.appId))!;
    expect(await appQueryKeyDAO.revoke(revoked.appId)).toEqual({
      tokenHash: hash(revokedKey.token),
    });
    expect(
      await appQueryKeyDAO.authenticate(hash(revokedKey.token)),
    ).toBeUndefined();

    const deletedApp = await appOf();
    const appKey = (await appQueryKeyDAO.rotate(deletedApp.appId))!;
    await appDAO.delete(deletedApp.appId, deletedApp.projectId);
    expect(await appQueryKeyDAO.authenticate(hash(appKey.token))).toBeUndefined();

    const deletedProject = await appOf();
    const projectKey = (await appQueryKeyDAO.rotate(deletedProject.appId))!;
    await projectDAO.delete(deletedProject.projectId);
    expect(
      await appQueryKeyDAO.authenticate(hash(projectKey.token)),
    ).toBeUndefined();
  });

  it("revoke returns the revoked hash, and undefined for an app with no key", async () => {
    const { appId } = await appOf();
    expect(await appQueryKeyDAO.revoke(appId)).toBeUndefined();
  });

  it("a service app and a frontend app may both have a key", async () => {
    for (const platform of ["service", "frontend"] as const) {
      const { appId } = await appOf(platform);
      expect(await appQueryKeyDAO.rotate(appId)).toBeDefined();
    }
  });
});
