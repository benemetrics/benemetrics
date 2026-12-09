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

  it("creates an issue once per app and fingerprint, and gives a deleted app none", async () => {
    const [app, other] = [await appOf(), await appOf()];
    const insert = (appId: string) =>
      issueDAO.insert({
        appId,
        fingerprint: "fp",
        firstRelease: null,
        receivedAt: new Date().toISOString(),
      });

    const created = await insert(app.id);
    expect(created).toMatchObject({ created: true });
    expect(await insert(app.id)).toEqual({ id: created!.id, created: false });
    expect(await insert(other.id)).toMatchObject({ created: true });
    expect(await insert(crypto.randomUUID())).toBeUndefined();
  });

  it("reopens a resolved issue once, and only in its app", async () => {
    const app = await appOf();
    const created = (await issueDAO.insert({
      appId: app.id,
      fingerprint: "fp",
      firstRelease: null,
      receivedAt: new Date().toISOString(),
    }))!;
    expect(await issueDAO.regress(app.id, "fp")).toBeUndefined();

    const resolvedAt = new Date().toISOString();
    expect(
      await issueDAO.update(created.id, (await appOf()).id, {
        status: "resolved",
        resolvedAt,
      }),
    ).toBeUndefined();
    expect(
      await issueDAO.update(created.id, app.id, {
        status: "resolved",
        resolvedAt,
      }),
    ).toMatchObject({ status: "resolved", resolvedAt });

    expect(await issueDAO.regress(app.id, "fp")).toEqual({ id: created.id });
    expect(await issueDAO.regress(app.id, "fp")).toBeUndefined();
    expect((await issueDAO.findById(created.id, app.id))?.status).toBe(
      "unresolved",
    );
  });

  it("counts and lists the app's fingerprints by status", async () => {
    const app = await appOf();
    const at = new Date().toISOString();
    for (const [fingerprint, status] of [
      ["a", "unresolved"],
      ["b", "resolved"],
      ["c", "ignored"],
      ["d", "ignored"],
    ] as const)
      await db
        .insert(issues)
        .values({ appId: app.id, fingerprint, status, lastSeen: at });
    await db
      .insert(issues)
      .values({ appId: (await appOf()).id, fingerprint: "x", lastSeen: at });

    expect(await issueDAO.countByStatus(app.id)).toEqual({
      unresolved: 1,
      resolved: 1,
      ignored: 2,
    });
    const find = (options: { included?: string[]; excluded?: string[] }) =>
      issueDAO
        .findFingerprintsByStatus(app.id, { ...options, limit: 10 })
        .then((list) => list.sort());
    expect(await find({ included: ["ignored"] })).toEqual(["c", "d"]);
    expect(await find({ excluded: ["ignored"] })).toEqual(["a", "b"]);
    expect(await find({})).toEqual(["a", "b", "c", "d"]);
    expect(
      await issueDAO.findFingerprintsByStatus(app.id, { limit: 3 }),
    ).toHaveLength(3);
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
