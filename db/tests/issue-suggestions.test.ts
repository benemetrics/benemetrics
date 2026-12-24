import { beforeAll, describe, expect, it } from "bun:test";
import { db } from "db";
import { eq, sql } from "drizzle-orm";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { issueDAO } from "db/dao/issues";
import { aiConnectionDAO } from "db/dao/ai/connection";
import { appAiSettingsDAO } from "db/dao/ai/settings";
import { issueSuggestionDAO } from "db/dao/ai/suggestions";
import { permissionGrantDAO } from "db/dao/permissions/grants";
import { appAiSettings, issueSuggestions } from "db/schema/ai";
import { jobs } from "db/schema/jobs";

const connection = { baseUrl: "https://ai.test/v1", model: "m" };

beforeAll(() => aiConnectionDAO.set(connection));

const appOf = async (projectId?: string) => {
  const project = projectId ?? (await projectDAO.create({ name: "p" })).id;
  return (await appDAO.create({ projectId: project, name: "a", platform: "backend" }))!;
};

const issueOf = async (appId: string, fingerprint = crypto.randomUUID()) => {
  const row = (await issueDAO.insert(appId, [{ fingerprint, release: null, receivedAt: new Date().toISOString() }]).then(([row]) => row))!;
  return { id: row.id, fingerprint };
};

const suggestJobs = async (issueId: string) =>
  (await db.select().from(jobs).where(sql`${jobs.name} = 'issue.suggest'`)).filter(
    (job) => (job.payload as unknown as { issueId: string }).issueId === issueId,
  );

const claim = (issueId: string, appId: string) =>
  issueSuggestionDAO.claim(issueId, appId, { id: "writer", groups: new Set(["admin"]) });
const yesterday = () => new Date(Date.now() - 24 * 3_600_000).toISOString().slice(0, 10);

describe("issue_suggestions source columns", () => {
  it("a new suggestion row has null refs and commit", async () => {
    const app = await appOf();
    const issue = await issueOf(app.id);
    await claim(issue.id, app.id);
    const [row] = await db.select().from(issueSuggestions).where(eq(issueSuggestions.issueId, issue.id));
    expect(row!.refs).toBeNull();
    expect(row!.commit).toBeNull();
  });
});

describe("issueSuggestionDAO attempt errors", () => {
  const pending = async () => {
    const app = await appOf();
    const issue = await issueOf(app.id);
    await claim(issue.id, app.id);
    const [job] = await suggestJobs(issue.id);
    const current = { id: job!.id, attempts: 2 };
    await db.update(jobs).set({ attempts: 2 }).where(eq(jobs.id, current.id));
    return { app, issue, current };
  };

  it("a pending row has no error and is not failed", async () => {
    const { app, issue } = await pending();
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ error: null, failed: false });
  });

  it("noteError records the reason on a pending row, only for the current claim", async () => {
    const { app, issue, current } = await pending();
    await issueSuggestionDAO.noteError(issue.id, "stale", { ...current, attempts: 1 });
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ error: null });
    await issueSuggestionDAO.noteError(issue.id, "The AI endpoint answered 502", current);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({
      text: null,
      failed: false,
      error: "The AI endpoint answered 502",
    });
  });

  it("failing keeps the last reason, and a regeneration clears it", async () => {
    const { app, issue, current } = await pending();
    await issueSuggestionDAO.noteError(issue.id, "ran out of tokens", current);
    await issueSuggestionDAO.fail(issue.id, current);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ failed: true, error: "ran out of tokens" });
    await issueSuggestionDAO.noteError(issue.id, "late", current);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ error: "ran out of tokens" });
    expect(await claim(issue.id, app.id)).toBe(202);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ failed: false, error: null, text: null });
  });
});

describe("issueSuggestionDAO fill with source context", () => {
  const refs = [{ path: "src/a.ts", from: 3, to: 9 }];
  const pending = async () => {
    const app = await appOf();
    const issue = await issueOf(app.id);
    await claim(issue.id, app.id);
    const [job] = await suggestJobs(issue.id);
    const current = { id: job!.id, attempts: 1 };
    await db.update(jobs).set({ attempts: 1 }).where(eq(jobs.id, current.id));
    return { app, issue, current };
  };

  it("fill writes text, model, refs and commit together under the generation guard, and find returns them", async () => {
    const { app, issue, current } = await pending();
    await issueSuggestionDAO.fill(issue.id, "old", "m", refs, "abc1234", { ...current, attempts: 2 });
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ text: null, refs: null, commit: null });
    await issueSuggestionDAO.fill(issue.id, "fix", "m", refs, "abc1234", current);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ text: "fix", model: "m", refs, commit: "abc1234" });
  });

  it("a regeneration clears refs and commit with the text", async () => {
    const { app, issue, current } = await pending();
    await issueSuggestionDAO.fill(issue.id, "fix", "m", refs, "abc1234", current);
    expect(await claim(issue.id, app.id)).toBe(202);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ text: null, model: null, refs: null, commit: null });
  });
});

describe("issueSuggestionDAO.find", () => {
  it("finds nothing before a claim, and nothing through another app", async () => {
    const app = await appOf();
    const other = await appOf();
    const issue = await issueOf(app.id);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toBeUndefined();
    await claim(issue.id, app.id);
    const found = await issueSuggestionDAO.find(issue.id, app.id);
    expect(found).toMatchObject({ text: null, model: null });
    expect((await suggestJobs(issue.id))[0]!.id).toBe(found!.generationId);
    expect(await issueSuggestionDAO.find(issue.id, other.id)).toBeUndefined();
  });
});

describe("issueSuggestionDAO.claim", () => {
  it("claims an issue of an app with no settings and queues its job", async () => {
    const app = await appOf();
    const issue = await issueOf(app.id);
    expect(await claim(issue.id, app.id)).toBe(202);
    const queued = await suggestJobs(issue.id);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload as unknown).toEqual({ appId: app.id, issueId: issue.id, requestedBy: "writer" });
  });

  it("claims nothing for an unknown issue or another app's issue", async () => {
    const app = await appOf();
    const other = await appOf();
    const issue = await issueOf(app.id);
    for (const [id, appId] of [
      [crypto.randomUUID(), app.id],
      [issue.id, other.id],
    ] as const) {
      expect(await claim(id, appId)).toBe(404);
    }
    expect(await suggestJobs(issue.id)).toHaveLength(0);
    expect(await issueSuggestionDAO.find(issue.id, app.id)).toBeUndefined();
  });

  it("refuses past the app's daily limit, counts a regeneration, and ignores yesterday", async () => {
    const app = await appOf();
    await appAiSettingsDAO.set(app.id, { dailyLimit: 2, autoMinRate: null, sendSource: true });
    const [a, b, c] = [
      await issueOf(app.id),
      await issueOf(app.id),
      await issueOf(app.id),
    ];
    expect(await claim(a.id, app.id)).toBe(202);
    expect(await claim(b.id, app.id)).toBe(202);
    expect(await claim(c.id, app.id)).toBe(429);
    expect(await suggestJobs(c.id)).toHaveLength(0);
    const [job] = await suggestJobs(a.id);
    await issueSuggestionDAO.fill(a.id, "old", "model", null, null, job!);
    expect(await claim(a.id, app.id)).toBe(429);
    expect(await suggestJobs(a.id)).toHaveLength(1);
    await db.update(appAiSettings).set({ quotaDay: yesterday() }).where(eq(appAiSettings.appId, app.id));
    expect(await claim(c.id, app.id)).toBe(202);
    expect(await claim(a.id, app.id)).toBe(202);
    expect(await suggestJobs(a.id)).toHaveLength(2);
  });

  it("lets only one of ten simultaneous claims through at a limit of one", async () => {
    const app = await appOf();
    await appAiSettingsDAO.set(app.id, { dailyLimit: 1, autoMinRate: null, sendSource: true });
    const issues = await Promise.all(Array.from({ length: 10 }, () => issueOf(app.id)));
    const results = await Promise.all(
      issues.map((issue) => claim(issue.id, app.id)),
    );
    expect(results.filter((result) => result === 202)).toHaveLength(1);
  });
});

describe("issueSuggestionDAO.fill and fail", () => {
  it("fills a pending row once, and fails only a pending row", async () => {
    const app = await appOf();
    const [a, b] = [await issueOf(app.id), await issueOf(app.id)];
    await claim(a.id, app.id);
    await claim(b.id, app.id);
    const [jobA] = await suggestJobs(a.id);
    const [jobB] = await suggestJobs(b.id);
    await issueSuggestionDAO.fill(a.id, "first", "m1", null, null, jobA!);
    await issueSuggestionDAO.fill(a.id, "second", "m2", null, null, jobA!);
    expect(await issueSuggestionDAO.find(a.id, app.id)).toMatchObject({
      text: "first",
      model: "m1",
    });
    await issueSuggestionDAO.fail(a.id, jobA!);
    await issueSuggestionDAO.fail(b.id, jobB!);
    expect(await issueSuggestionDAO.find(a.id, app.id)).toBeDefined();
    expect(await issueSuggestionDAO.find(b.id, app.id)).toMatchObject({ failed: true, text: null });
  });
});

describe("issueSuggestionDAO.claimAuto", () => {
  it("claims the first eligible issues in the given order, up to what is left of the limit", async () => {
    const app = await appOf();
    await appAiSettingsDAO.set(app.id, { dailyLimit: 2, autoMinRate: 1, sendSource: true });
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
    await appAiSettingsDAO.set(app.id, { dailyLimit: 10, autoMinRate: 1, sendSource: true });
    const resolved = await issueOf(app.id);
    await issueDAO.update(resolved.id, app.id, {
      status: "resolved",
      resolvedAt: new Date().toISOString(),
    });
    const done = await issueOf(app.id);
    await claim(done.id, app.id);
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
    await appAiSettingsDAO.set(app.id, { dailyLimit: 5, autoMinRate: null, sendSource: true });
    expect(await issueSuggestionDAO.claimAuto(app.id, 1, [issue.fingerprint])).toBe(0);
    await appAiSettingsDAO.set(app.id, { dailyLimit: 5, autoMinRate: 1, sendSource: true });
    expect(await issueSuggestionDAO.claimAuto(app.id, 1, [])).toBe(0);
  });
});

describe("appAiSettingsDAO.listAuto remaining", () => {
  it("subtracts today's suggestions and leaves out an app whose limit is spent", async () => {
    const app = await appOf();
    await appAiSettingsDAO.set(app.id, { dailyLimit: 2, autoMinRate: 1, sendSource: true });
    const [a, b] = [await issueOf(app.id), await issueOf(app.id)];
    await claim(a.id, app.id);
    const remaining = async () =>
      (await appAiSettingsDAO.listAuto()).find((row) => row.appId === app.id)?.remaining;
    expect(await remaining()).toBe(1);
    await claim(b.id, app.id);
    expect(await remaining()).toBeUndefined();
    await db.update(appAiSettings).set({ quotaDay: yesterday() }).where(eq(appAiSettings.appId, app.id));
    expect(await remaining()).toBe(2);
  });
});

it("coalesces repeated requests while a suggestion is pending", async () => {
  const app = await appOf();
  const issue = await issueOf(app.id);
  const claims = await Promise.all(
    Array.from({ length: 5 }, () => claim(issue.id, app.id)),
  );
  expect(claims.every((result) => result === 202)).toBe(true);
  expect(await suggestJobs(issue.id)).toHaveLength(1);
});

it("answers every concurrent request for one issue 202 and charges one slot, even at the limit", async () => {
  const app = await appOf();
  await appAiSettingsDAO.set(app.id, { dailyLimit: 1, autoMinRate: null, sendSource: true });
  for (let round = 0; round < 10; round++) {
    const issue = await issueOf(app.id);
    await db.update(appAiSettings).set({ quotaUsed: 0 }).where(eq(appAiSettings.appId, app.id));
    const claims = await Promise.all(Array.from({ length: 5 }, () => claim(issue.id, app.id)));
    expect(claims).toEqual([202, 202, 202, 202, 202]);
    expect(await suggestJobs(issue.id)).toHaveLength(1);
    const [settings] = await db.select().from(appAiSettings).where(eq(appAiSettings.appId, app.id));
    expect(settings!.quotaUsed).toBe(1);
  }
});

it("keeps a failed generation in the daily budget and allows a manual retry", async () => {
  const app = await appOf();
  await appAiSettingsDAO.set(app.id, { dailyLimit: 1, autoMinRate: 1, sendSource: true });
  const a = await issueOf(app.id);
  const b = await issueOf(app.id);
  await claim(a.id, app.id);
  const [job] = await suggestJobs(a.id);
  await issueSuggestionDAO.fail(a.id, job!);
  expect(await issueSuggestionDAO.find(a.id, app.id)).toMatchObject({ failed: true, text: null });
  expect(await issueSuggestionDAO.claimAuto(app.id, 1, [a.fingerprint, b.fingerprint])).toBe(0);
  expect(await claim(b.id, app.id)).toBe(429);
  expect(await claim(a.id, app.id)).toBe(202);
  expect(await claim(b.id, app.id)).toBe(429);
});

it("only lets the current job claim finish a pending suggestion", async () => {
  const app = await appOf();
  const issue = await issueOf(app.id);
  await claim(issue.id, app.id);
  const [job] = await suggestJobs(issue.id);
  const current = { id: job!.id, attempts: 2 };
  await db.update(jobs).set({ attempts: current.attempts }).where(eq(jobs.id, current.id));
  const expired = { ...current, attempts: 1 };

  await issueSuggestionDAO.fill(issue.id, "old", "model", null, null, expired);
  await issueSuggestionDAO.fail(issue.id, expired);
  expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ text: null });
  await issueSuggestionDAO.fill(issue.id, "current", "model", null, null, current);
  expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ text: "current" });

  await claim(issue.id, app.id);
  await issueSuggestionDAO.fail(issue.id, current);
  expect(await issueSuggestionDAO.find(issue.id, app.id)).toMatchObject({ text: null });
  expect(await issueSuggestionDAO.find(issue.id, app.id, current.id)).toBeUndefined();
});

it("discards automatic candidates selected under an outdated rate", async () => {
  const app = await appOf();
  const issue = await issueOf(app.id);
  await appAiSettingsDAO.set(app.id, { dailyLimit: 5, autoMinRate: 2, sendSource: true });
  expect(await issueSuggestionDAO.claimAuto(app.id, 1, [issue.fingerprint])).toBe(0);
  expect(await suggestJobs(issue.id)).toHaveLength(0);
  expect(await issueSuggestionDAO.claimAuto(app.id, 2, [issue.fingerprint])).toBe(1);
});

it("shares the final slot between concurrent manual and automatic claims", async () => {
  const app = await appOf();
  await appAiSettingsDAO.set(app.id, { dailyLimit: 1, autoMinRate: 1, sendSource: true });
  const a = await issueOf(app.id);
  const b = await issueOf(app.id);
  const [manual, automatic] = await Promise.all([
    claim(a.id, app.id),
    issueSuggestionDAO.claimAuto(app.id, 1, [b.fingerprint]),
  ]);
  expect(Number(manual === 202) + automatic).toBe(1);
  expect((await suggestJobs(a.id)).length + (await suggestJobs(b.id)).length).toBe(1);
});

it("checks app scope and writer access inside the claim", async () => {
  const app = await appOf();
  const issue = await issueOf(app.id);
  const reader = { id: "quota-reader", groups: new Set<string>() };
  await permissionGrantDAO.create({
    identityId: reader.id, projectIds: [app.projectId], isEnabled: true,
  });
  expect(await issueSuggestionDAO.claim(issue.id, app.id, reader)).toBe(403);
  expect(await issueSuggestionDAO.claim(issue.id, app.id, { ...reader, id: "outsider" })).toBe(404);
  await aiConnectionDAO.delete();
  expect(await issueSuggestionDAO.claim(issue.id, app.id, { id: "writer", groups: new Set(["admin"]) })).toBe(503);
  await aiConnectionDAO.set(connection);
  expect(await suggestJobs(issue.id)).toHaveLength(0);
});

it("keeps reservations when an admin sets or changes the daily limit", async () => {
  const app = await appOf();
  const a = await issueOf(app.id);
  const b = await issueOf(app.id);
  expect(await claim(a.id, app.id)).toBe(202);
  await appAiSettingsDAO.set(app.id, { dailyLimit: 1, autoMinRate: 1, sendSource: true });
  expect(await claim(b.id, app.id)).toBe(429);
  await appAiSettingsDAO.set(app.id, { dailyLimit: 2, autoMinRate: 1, sendSource: true });
  expect(await claim(b.id, app.id)).toBe(202);
  expect((await appAiSettingsDAO.listAuto()).find((row) => row.appId === app.id)).toBeUndefined();
});
