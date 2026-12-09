import { describe, expect, it } from "bun:test";
import { db } from "db";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { issueDAO } from "db/dao/issues";
import { issues } from "db/schema/issues";
import { eq } from "drizzle-orm";

describe("issueDAO.deleteStale", () => {
  it("deletes the issues last seen before the cutoff, 1000 at a time", async () => {
    const { id: projectId } = await projectDAO.create({ name: "p" });
    const app = (await appDAO.create({
      projectId,
      name: "a",
      platform: "service",
    }))!;
    await db.insert(issues).values([
      ...Array.from({ length: 1500 }, (_, i) => ({
        appId: app.id,
        fingerprint: `old${i}`,
        lastSeen: "2026-01-01T00:00:00.000Z",
      })),
      { appId: app.id, fingerprint: "new", lastSeen: "2026-06-01T00:00:00.000Z" },
    ]);
    const cutoff = "2026-03-01T00:00:00.000Z";

    expect(await issueDAO.deleteStale(cutoff)).toBe(1000);
    expect(await issueDAO.deleteStale(cutoff)).toBe(500);
    expect(await issueDAO.deleteStale(cutoff)).toBe(0);
    expect(
      (
        await db
          .select({ fingerprint: issues.fingerprint })
          .from(issues)
          .where(eq(issues.appId, app.id))
      ).map(({ fingerprint }) => fingerprint),
    ).toEqual(["new"]);
  });
});
