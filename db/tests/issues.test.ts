import type { IssueStatus } from "shared/issues";
import { describe, expect, it } from "bun:test";
import { db } from "db";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { issueDAO } from "db/dao/issues";
import { issues } from "db/schema/issues";
import { eq } from "drizzle-orm";

describe("issueDAO.findReleaseStates", () => {
  it("reads every requested fingerprint, 200 at a time", async () => {
    const { id: projectId } = await projectDAO.create({ name: "p" });
    const app = (await appDAO.create({
      projectId,
      name: "a",
      platform: "service",
    }))!;
    const fingerprints = Array.from({ length: 201 }, (_, i) => `fp${i}`);
    await db
      .insert(issues)
      .values(
        fingerprints.map((fingerprint) => ({
          appId: app.id,
          fingerprint,
          lastSeen: new Date().toISOString(),
        })),
      );

    const states = await issueDAO.findReleaseStates(app.id, fingerprints);

    expect(states.map(({ fingerprint }) => fingerprint).sort()).toEqual(
      [...fingerprints].sort(),
    );
  });
});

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
      await issueDAO.insert(app.id, [{ fingerprint, release: null, receivedAt: new Date().toISOString() }]).then(([row]) => row);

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
      issueDAO.insert(appId, [{ fingerprint: "fp", release: null, receivedAt: new Date().toISOString() }]).then(([row]) => row);

    const created = await insert(app.id);
    expect(created).toMatchObject({ created: true });
    expect(await insert(app.id)).toMatchObject({ id: created!.id, created: false, regressed: false });
    expect(await insert(other.id)).toMatchObject({ created: true });
    expect(await insert(crypto.randomUUID())).toBeUndefined();
  });

  it("ignores events received before resolution and reopens for later events", async () => {
    const app = await appOf();
    const fingerprint = crypto.randomUUID();

    const { id } = (await issueDAO.insert(app.id, [{ fingerprint, release: "1.0.0", receivedAt: "2026-01-01T00:00:00.000Z" }]).then(([row]) => row))!;
    await issueDAO.update(id, app.id, {
      status: "resolved",
      resolvedAt: "2026-01-03T00:00:00.000Z",
    });
    const before = await issueDAO.insert(app.id, [{ fingerprint, release: "1.1.0", receivedAt: "2026-01-02T00:00:00.000Z" }]).then(([row]) => row);
    expect(before?.regressed).toBe(false);
    const after = await issueDAO.insert(app.id, [{ fingerprint, release: "1.2.0", receivedAt: "2026-01-04T00:00:00.000Z" }]).then(([row]) => row);
    expect(after?.regressed).toBe(true);

    const [state] = await issueDAO.findReleaseStates(app.id, [fingerprint]);
    expect(state).toMatchObject({
      status: "unresolved",
      regressedReleases: ["1.2.0"],
    });
  });

  it("clears resolvedAt when an event reopens the issue", async () => {
    const app = await appOf();
    const fingerprint = crypto.randomUUID();
    const { id } = (await issueDAO.insert(app.id, [{ fingerprint, release: "1.0.0", receivedAt: "2026-01-01T00:00:00.000Z" }]).then(([row]) => row))!;
    await issueDAO.update(id, app.id, {
      status: "resolved",
      resolvedAt: "2026-01-02T00:00:00.000Z",
    });
    await issueDAO.insert(app.id, [{ fingerprint, release: "1.1.0", receivedAt: "2026-01-03T00:00:00.000Z" }]).then(([row]) => row);

    expect(await issueDAO.findById(id, app.id)).toMatchObject({
      status: "unresolved",
      resolvedAt: null,
    });
  });

  it("records each release an issue regressed in once", async () => {
    const app = await appOf();
    const fingerprint = crypto.randomUUID();
    const { id } = (await issueDAO.insert(app.id, [{ fingerprint, release: "1.0.0", receivedAt: "2026-01-01T00:00:00.000Z" }]).then(([row]) => row))!;
    // Regressions in two releases stamped the same millisecond, then the
    // first release regressing again.
    for (const release of ["1.1.0", "1.2.0", "1.1.0"]) {
      await issueDAO.update(id, app.id, {
        status: "resolved",
        resolvedAt: "2026-01-02T00:00:00.000Z",
      });
      const row = await issueDAO.insert(app.id, [{ fingerprint, release, receivedAt: "2026-01-03T00:00:00.000Z" }]).then(([row]) => row);
      expect(row?.regressed).toBe(true);
    }

    const [state] = await issueDAO.findReleaseStates(app.id, [fingerprint]);
    expect(state?.regressedReleases.toSorted()).toEqual(["1.1.0", "1.2.0"]);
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
    const find = (options: { included?: IssueStatus[]; excluded?: IssueStatus[] }) =>
      issueDAO
        .findFingerprintsByStatus(app.id, options)
        .then((list) => list.sort());
    expect(await find({ included: ["ignored"] })).toEqual(["c", "d"]);
    expect(await find({ excluded: ["ignored"] })).toEqual(["a", "b"]);
    expect(await find({})).toEqual(["a", "b", "c", "d"]);
  });

  it("advances last_seen when an issue repeats", async () => {
    const app = await appOf();
    const later = new Date(Date.now() + 1000).toISOString();
    const created = await issueDAO.insert(app.id, [{ fingerprint: "fp", release: "1.0.0", receivedAt: new Date().toISOString() }]).then(([row]) => row);
    await issueDAO.insert(app.id, [{ fingerprint: "fp", release: "1.0.0", receivedAt: later }]).then(([row]) => row);

    expect((await issueDAO.findById(created!.id, app.id))!.lastSeen).toBe(
      later,
    );
  });

  it("upserts many fingerprints in one statement and reports which opened or reopened an issue", async () => {
    const app = await appOf();
    const outcome = (rows: { fingerprint: string; created: boolean; regressed: boolean }[]) =>
      rows.map(({ fingerprint, created, regressed }) => [fingerprint, created, regressed]).sort();
    const first = await issueDAO.insert(app.id, [
      { fingerprint: "a", release: "1.0", receivedAt: "2026-01-01T00:00:00.000Z" },
      { fingerprint: "b", release: null, receivedAt: "2026-01-01T00:00:00.000Z" },
    ]);
    expect(outcome(first)).toEqual([["a", true, false], ["b", true, false]]);

    await issueDAO.update(first.find((row) => row.fingerprint === "a")!.id, app.id, {
      status: "resolved",
      resolvedAt: "2026-01-02T00:00:00.000Z",
    });
    const again = await issueDAO.insert(app.id, [
      { fingerprint: "a", release: "2.0", receivedAt: "2026-01-03T00:00:00.000Z" },
      { fingerprint: "b", release: "2.0", receivedAt: "2026-01-03T00:00:00.000Z" },
      { fingerprint: "c", release: "2.0", receivedAt: "2026-01-03T00:00:00.000Z" },
    ]);
    expect(outcome(again)).toEqual([["a", false, true], ["b", false, false], ["c", true, false]]);

    const states = await issueDAO.findReleaseStates(app.id, ["a", "b", "c"]);
    expect(states.map(({ fingerprint, regressedReleases }) => [fingerprint, regressedReleases]).sort()).toEqual([
      ["a", ["2.0"]],
      ["b", []],
      ["c", []],
    ]);
    expect(await issueDAO.insert(app.id, [])).toEqual([]);
    expect(await issueDAO.insert(crypto.randomUUID(), [{ fingerprint: "a", release: null, receivedAt: "2026-01-03T00:00:00.000Z" }])).toEqual([]);
  });

  it("keeps creation time when older events arrive and finds it past 65,535 parameters", async () => {
    const app = await appOf();
    const created = await issueDAO.insert(app.id, [{ fingerprint: "fp", release: "2.0", receivedAt: "2026-01-02T00:00:00.000Z" }]).then(([row]) => row);
    await issueDAO.insert(app.id, [{ fingerprint: "fp", release: null, receivedAt: "2026-01-01T00:00:00.000Z" }]).then(([row]) => row);
    const fingerprints = Array.from({ length: 70_000 }, (_, i) => `x-${i}`);
    fingerprints.push("fp");
    const [found] = await issueDAO.findByIdentity(app.id, fingerprints);
    expect(found).toMatchObject({ id: created?.id, createdAt: "2026-01-02T00:00:00.000Z" });
  });
});
