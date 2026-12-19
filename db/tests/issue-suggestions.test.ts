import { describe, expect, it } from "bun:test";
import { db } from "db";
import { eq, sql } from "drizzle-orm";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { issueDAO } from "db/dao/issues";
import { appAiSettingsDAO } from "db/dao/ai/settings";
import { issueSuggestionDAO } from "db/dao/ai/suggestions";
import { issueSuggestions } from "db/schema/ai";
import { jobs } from "db/schema/jobs";

const appOf = async (projectId?: string) => {
  const project = projectId ?? (await projectDAO.create({ name: "p" })).id;
  return (await appDAO.create({ projectId: project, name: "a", platform: "backend" }))!;
};

const issueOf = async (appId: string, fingerprint = crypto.randomUUID()) => {
  const row = (await issueDAO.insert({
    appId,
    fingerprint,
    release: null,
    receivedAt: new Date().toISOString(),
  }))!;
  return { id: row.id, fingerprint };
};

const suggestJobs = async (issueId: string) =>
  (await db.select().from(jobs).where(sql`${jobs.name} = 'issue.suggest'`)).filter(
    (job) => (job.payload as unknown as { issueId: string }).issueId === issueId,
  );

const dayAgo = () => new Date(Date.now() - 36 * 3_600_000).toISOString();

describe("issueSuggestionDAO.find", () => {
  it("finds nothing before a claim, and nothing through another app", async () => {
    const app = await appOf();
    const other = await appOf();
    const issue = await issueOf(app.id);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toBeUndefined();
    await issueSuggestionDAO.claim(issue.id, app.id);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({
      text: null,
      model: null,
    });
    expect(await issueSuggestionDAO.find(issue.id, other.id)).toBeUndefined();
  });
});

describe("issueSuggestionDAO.claim", () => {
  it("claims an issue of an app with no settings and queues its job", async () => {
    const app = await appOf();
    const issue = await issueOf(app.id);
    expect(await issueSuggestionDAO.claim(issue.id, app.id)).toEqual({
      found: true,
      claimed: true,
    });
    const queued = await suggestJobs(issue.id);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload as unknown).toEqual({ appId: app.id, issueId: issue.id });
  });

  it("claims nothing for an unknown issue or another app's issue", async () => {
    const app = await appOf();
    const other = await appOf();
    const issue = await issueOf(app.id);
    for (const [id, appId] of [
      [crypto.randomUUID(), app.id],
      [issue.id, other.id],
    ] as const) {
      expect(await issueSuggestionDAO.claim(id, appId)).toEqual({
        found: false,
        claimed: false,
      });
    }
    expect(await suggestJobs(issue.id)).toHaveLength(0);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toBeUndefined();
  });

  it("refuses past the app's daily limit, lets the same issue be regenerated, and ignores yesterday", async () => {
    const app = await appOf();
    await appAiSettingsDAO.set(app.id, { dailyLimit: 2, autoMinRate: null });
    const [a, b, c] = [
      await issueOf(app.id),
      await issueOf(app.id),
      await issueOf(app.id),
    ];
    expect((await issueSuggestionDAO.claim(a.id, app.id)).claimed).toBe(true);
    expect((await issueSuggestionDAO.claim(b.id, app.id)).claimed).toBe(true);
    expect(await issueSuggestionDAO.claim(c.id, app.id)).toEqual({
      found: true,
      claimed: false,
    });
    expect(await suggestJobs(c.id)).toHaveLength(0);
    expect((await issueSuggestionDAO.claim(a.id, app.id)).claimed).toBe(true);
    await db
      .update(issueSuggestions)
      .set({ createdAt: dayAgo() })
      .where(eq(issueSuggestions.issueId, a.id));
    expect((await issueSuggestionDAO.claim(c.id, app.id)).claimed).toBe(true);
  });

  it("lets only one of ten simultaneous claims through at a limit of one", async () => {
    const app = await appOf();
    await appAiSettingsDAO.set(app.id, { dailyLimit: 1, autoMinRate: null });
    const issues = await Promise.all(Array.from({ length: 10 }, () => issueOf(app.id)));
    const results = await Promise.all(
      issues.map((issue) => issueSuggestionDAO.claim(issue.id, app.id)),
    );
    expect(results.filter((result) => result.claimed)).toHaveLength(1);
  });
});

describe("issueSuggestionDAO.fill and fail", () => {
  it("fills a pending row once, and fails only a pending row", async () => {
    const app = await appOf();
    const [a, b] = [await issueOf(app.id), await issueOf(app.id)];
    await issueSuggestionDAO.claim(a.id, app.id);
    await issueSuggestionDAO.claim(b.id, app.id);
    const [jobA] = await suggestJobs(a.id);
    const [jobB] = await suggestJobs(b.id);
    await issueSuggestionDAO.fill(a.id, "first", "m1", jobA!);
    await issueSuggestionDAO.fill(a.id, "second", "m2", jobA!);
    expect(await issueSuggestionDAO.find(a.id, app.id)).toMatchObject({
      text: "first",
      model: "m1",
    });
    await issueSuggestionDAO.fail(a.id, jobA!);
    await issueSuggestionDAO.fail(b.id, jobB!);
    expect(await issueSuggestionDAO.find(a.id, app.id)).toBeDefined();
    expect(await issueSuggestionDAO.find(b.id, app.id)).toBeUndefined();
  });
});

describe("issueSuggestionDAO.claimAuto", () => {
  it("claims the first eligible issues in the given order, up to what is left of the limit", async () => {
    const app = await appOf();
    await appAiSettingsDAO.set(app.id, { dailyLimit: 2, autoMinRate: 1 });
    const issues = [
      await issueOf(app.id),
      await issueOf(app.id),
      await issueOf(app.id),
    ];
    const order = [issues[2]!, issues[0]!, issues[1]!].map((issue) => issue.fingerprint);
    expect(await issueSuggestionDAO.claimAuto(app.id, 1, order)).toBe(2);
    expect(await issueSuggestionDAO.find(issues[2]!.id, app.id)).toBeDefined();
    expect(await issueSuggestionDAO.find(issues[0]!.id, app.id)).toBeDefined();
    expect(await issueSuggestionDAO.find(issues[1]!.id, app.id)).toBeUndefined();
    expect(await suggestJobs(issues[2]!.id)).toHaveLength(1);
    expect(await suggestJobs(issues[1]!.id)).toHaveLength(0);
    expect(await issueSuggestionDAO.claimAuto(app.id, 1, order)).toBe(0);
  });

  it("skips resolved issues, issues that already have a row, and another app's issues", async () => {
    const app = await appOf();
    const other = await appOf();
    await appAiSettingsDAO.set(app.id, { dailyLimit: 10, autoMinRate: 1 });
    const resolved = await issueOf(app.id);
    await issueDAO.update(resolved.id, app.id, {
      status: "resolved",
      resolvedAt: new Date().toISOString(),
    });
    const done = await issueOf(app.id);
    await issueSuggestionDAO.claim(done.id, app.id);
    const foreign = await issueOf(other.id);
    const fresh = await issueOf(app.id);
    const claimed = await issueSuggestionDAO.claimAuto(app.id, 1, [
      resolved.fingerprint,
      done.fingerprint,
      foreign.fingerprint,
      fresh.fingerprint,
    ]);
    expect(claimed).toBe(1);
    expect(await issueSuggestionDAO.find(fresh.id, app.id)).toBeDefined();
    expect(await issueSuggestionDAO.find(resolved.id, app.id)).toBeUndefined();
    expect(await issueSuggestionDAO.find(foreign.id, other.id)).toBeUndefined();
  });

  it("claims nothing for an app with no rate or no fingerprints", async () => {
    const app = await appOf();
    const issue = await issueOf(app.id);
    expect(await issueSuggestionDAO.claimAuto(app.id, 1, [issue.fingerprint])).toBe(0);
    await appAiSettingsDAO.set(app.id, { dailyLimit: 5, autoMinRate: null });
    expect(await issueSuggestionDAO.claimAuto(app.id, 1, [issue.fingerprint])).toBe(0);
    await appAiSettingsDAO.set(app.id, { dailyLimit: 5, autoMinRate: 1 });
    expect(await issueSuggestionDAO.claimAuto(app.id, 1, [])).toBe(0);
  });
});

describe("appAiSettingsDAO.listAuto remaining", () => {
  it("subtracts today's suggestions and leaves out an app whose limit is spent", async () => {
    const app = await appOf();
    await appAiSettingsDAO.set(app.id, { dailyLimit: 2, autoMinRate: 1 });
    const [a, b] = [await issueOf(app.id), await issueOf(app.id)];
    await issueSuggestionDAO.claim(a.id, app.id);
    const remaining = async () =>
      (await appAiSettingsDAO.listAuto()).find((row) => row.appId === app.id)?.remaining;
    expect(await remaining()).toBe(1);
    await issueSuggestionDAO.claim(b.id, app.id);
    expect(await remaining()).toBeUndefined();
    await db
      .update(issueSuggestions)
      .set({ createdAt: dayAgo() })
      .where(eq(issueSuggestions.issueId, a.id));
    expect(await remaining()).toBe(1);
  });
});

it("coalesces repeated requests while a suggestion is pending", async () => {
  const app = await appOf();
  const issue = await issueOf(app.id);
  const claims = await Promise.all(
    Array.from({ length: 5 }, () => issueSuggestionDAO.claim(issue.id, app.id)),
  );
  expect(claims.every(({ claimed }) => claimed)).toBe(true);
  expect(await suggestJobs(issue.id)).toHaveLength(1);
});

it("keeps a failed generation in the daily budget and allows a manual retry", async () => {
  const app = await appOf();
  await appAiSettingsDAO.set(app.id, { dailyLimit: 1, autoMinRate: 1 });
  const a = await issueOf(app.id);
  const b = await issueOf(app.id);
  await issueSuggestionDAO.claim(a.id, app.id);
  const [job] = await suggestJobs(a.id);
  await issueSuggestionDAO.fail(a.id, job!);
  expect(await issueSuggestionDAO.find(a.id, app.id)).toBeUndefined();
  expect(await issueSuggestionDAO.claimAuto(app.id, 1, [a.fingerprint, b.fingerprint])).toBe(0);
  expect((await issueSuggestionDAO.claim(b.id, app.id)).claimed).toBe(false);
  expect((await issueSuggestionDAO.claim(a.id, app.id)).claimed).toBe(true);
});

it("only lets the current job claim finish a pending suggestion", async () => {
  const app = await appOf();
  const issue = await issueOf(app.id);
  await issueSuggestionDAO.claim(issue.id, app.id);
  const [job] = await suggestJobs(issue.id);
  const current = { id: job!.id, attempts: 2 };
  await db.update(jobs).set({ attempts: current.attempts }).where(eq(jobs.id, current.id));
  const expired = { ...current, attempts: 1 };

  await issueSuggestionDAO.fill(issue.id, "old", "model", expired);
  await issueSuggestionDAO.fail(issue.id, expired);
  expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ text: null });
  await issueSuggestionDAO.fill(issue.id, "current", "model", current);
  expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ text: "current" });

  await issueSuggestionDAO.claim(issue.id, app.id);
  await issueSuggestionDAO.fail(issue.id, current);
  expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ text: null });
  expect(await issueSuggestionDAO.find(issue.id, app.id, current.id)).toBeUndefined();
});

it("discards automatic candidates selected under an outdated rate", async () => {
  const app = await appOf();
  const issue = await issueOf(app.id);
  await appAiSettingsDAO.set(app.id, { dailyLimit: 5, autoMinRate: 2 });
  expect(await issueSuggestionDAO.claimAuto(app.id, 1, [issue.fingerprint])).toBe(0);
  expect(await suggestJobs(issue.id)).toHaveLength(0);
  expect(await issueSuggestionDAO.claimAuto(app.id, 2, [issue.fingerprint])).toBe(1);
});
