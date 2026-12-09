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
      {
        appId: app.id,
        fingerprint: "new",
        lastSeen: "2026-06-01T00:00:00.000Z",
      },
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

describe("issueDAO", () => {
  const appOf = async () => {
    const { id: projectId } = await projectDAO.create({ name: "p" });
    return (await appDAO.create({
      projectId,
      name: "a",
      platform: "service",
    }))!;
  };

  it("counts the app's issues created since a time", async () => {
    const app = await appOf();
    const since = new Date().toISOString();
    for (const fingerprint of ["a", "b", "a"])
      await issueDAO.insert({
        appId: app.id,
        fingerprint,
        firstRelease: null,
        receivedAt: new Date().toISOString(),
      });

    expect(await issueDAO.countNewSince(app.id, since)).toBe(2);
    expect(
      await issueDAO.countNewSince(
        app.id,
        new Date(Date.now() + 60_000).toISOString(),
      ),
    ).toBe(0);
    expect(await issueDAO.countNewSince((await appOf()).id, since)).toBe(0);
  });

  it("advances last_seen when an issue repeats", async () => {
    const app = await appOf();
    const later = new Date(Date.now() + 1000).toISOString();
    const created = await issueDAO.insert({
      appId: app.id,
      fingerprint: "fp",
      firstRelease: "1.0.0",
      receivedAt: new Date().toISOString(),
    });
    await issueDAO.insert({
      appId: app.id,
      fingerprint: "fp",
      firstRelease: "1.0.0",
      receivedAt: later,
    });

    expect((await issueDAO.findById(created!.id, app.id))!.lastSeen).toBe(
      later,
    );
  });

  it("keeps the first release of the issue's first event, found past 65,535 parameters", async () => {
    const app = await appOf();
    for (const firstRelease of [null, "2.0.0"])
      await issueDAO.insert({
        appId: app.id,
        fingerprint: "fp",
        firstRelease,
        receivedAt: new Date().toISOString(),
      });

    const fingerprints = Array.from({ length: 70_000 }, (_, i) => `x-${i}`);
    fingerprints.push("fp");
    const [found] = await issueDAO.findByIdentity(app.id, fingerprints);
    expect(found?.fingerprint).toBe("fp");
    expect(found?.firstRelease).toBeNull();
  });
});
