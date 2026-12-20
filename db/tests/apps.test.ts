import { describe, expect, it } from "bun:test";
import { db } from "db";
import type { Platform } from "shared/apps";
import { projectDAO } from "db/dao/projects";
import { appAiDAO, appDAO, appSdkDAO, appServiceDAO } from "db/dao/apps";
import { issueDAO } from "db/dao/issues";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { sourceMapDAO } from "db/dao/source-maps";
import { apps, appSdks } from "db/schema/apps";
import { issues } from "db/schema/issues";
import { sourceMaps } from "db/schema/source-maps";
import { jobs as jobRows } from "db/schema/jobs";
import { eq, sql } from "drizzle-orm";

const projectId = async () => (await projectDAO.create({ name: "p" })).id;

const appOf = async (projectId: string, platform: Platform = "service") =>
  (await appDAO.create({ projectId, name: "a", platform }))!;

const issueOf = (appId: string, fingerprint = crypto.randomUUID()) =>
  issueDAO.insert({
    appId,
    fingerprint,
    release: null,
    receivedAt: new Date().toISOString(),
  });

const logConfig = {
  format: "json" as const,
  regex: "",
  mappings: [],
  unmapped: "drop" as const,
  version: 1,
};

describe("appDAO", () => {
  it("keeps an inactive app until its foreign-key children are cleaned up", async () => {
    const project = await projectId();
    const app = await appOf(project, "frontend");
    const token = (await appSdkDAO.rotateToken(app.id))!;
    await issueOf(app.id);
    await sourceMapDAO.create(app.id, [{ release: "v1", dist: null, filename: "app.js.map", debugId: null, checksum: "x" }]);
    await appDAO.delete(app.id, project);
    expect(await appDAO.findById(app.id)).toBeUndefined();
    expect(await appDAO.findByPublicKey(app.publicKey)).toBeUndefined();
    expect(await appSdkDAO.findByTokenHash(Bun.SHA256.hash(token.token, "hex"))).toBeUndefined();
    expect(await issueOf(app.id)).toBeUndefined();
    expect(await sourceMapDAO.create(app.id, [{ release: "v2", dist: null, filename: "new.map", debugId: null, checksum: "y" }])).toEqual([]);
    await expect(appDAO.deleteInactive(app.id).execute()).rejects.toThrow();
    await appDAO.deleteIssues(app.id);
    await sourceMapDAO.deleteByApp(app.id);
    expect(await appDAO.deleteInactive(app.id)).toEqual([{ id: app.id }]);
  });

  it("deletes an inactive project after its last app cleanup completes", async () => {
    const project = await projectId();
    const first = await appOf(project);
    const second = await appOf(project);
    await projectDAO.delete(project);
    await appDAO.delete(first.id, project);
    await appDAO.delete(second.id, project);
    await appDAO.deleteInactive(first.id);
    await projectDAO.deleteInactiveIfEmpty(project);
    expect(await db.$count(apps, eq(apps.projectId, project))).toBe(1);
    await appDAO.deleteInactive(second.id);
    await projectDAO.deleteInactiveIfEmpty(project);
    await expect(db.insert(apps).values({ projectId: project, name: "orphan", platform: "service" }).execute()).rejects.toThrow();
  });
  it("keeps allowed origins to frontend apps", async () => {
    const project = await projectId();
    const web = await appOf(project, "frontend");
    expect(web.allowedOrigins).toEqual([]);
    const origins = ["https://shop.example", "http://localhost:3000"];
    expect(
      await appDAO.update(web.id, { name: "web", allowedOrigins: origins }),
    ).toMatchObject({ allowedOrigins: origins });
    expect(await appDAO.findById(web.id)).toMatchObject({ allowedOrigins: origins });
    expect(await appDAO.findByPublicKey(web.publicKey)).toMatchObject({
      allowedOrigins: origins,
    });
    expect(await appDAO.update(web.id, { name: "renamed" })).toMatchObject({
      allowedOrigins: origins,
    });

    const server = await appOf(project, "backend");
    await expect(
      appDAO.update(server.id, { name: "b", allowedOrigins: origins }),
    ).rejects.toThrow();
    expect(
      await appDAO.update(server.id, { name: "b", allowedOrigins: [] }),
    ).toMatchObject({ allowedOrigins: [] });
  });

  it("saves the repository on the app, updates it apart from the other fields, and clears it", async () => {
    const app = await appOf(await projectId(), "backend");
    expect(await appDAO.findById(app.id)).toMatchObject({ repoUrl: null, repoBranch: null });
    const repo = { repoUrl: "https://github.com/acme/shop", repoBranch: "develop" };
    expect(await appDAO.update(app.id, repo)).toMatchObject(repo);
    expect(await appDAO.update(app.id, repo)).toMatchObject(repo);
    expect(await appDAO.update(app.id, { name: "renamed" })).toMatchObject({ name: "renamed", ...repo });
    expect(await appDAO.findById(app.id)).toMatchObject(repo);
    expect(await appDAO.update(app.id, { repoBranch: null })).toMatchObject({ repoUrl: repo.repoUrl, repoBranch: null });
    expect(await appDAO.update(crypto.randomUUID(), repo)).toBeUndefined();
  });

  it("rejects an app whose project does not exist", async () => {
    await expect(db.insert(apps).values({ projectId: crypto.randomUUID(), name: "orphan", platform: "service" }).execute()).rejects.toThrow();
  });

  it("refuses source-map rows for a service app at the foreign key", async () => {
    const app = await appOf(await projectId());
    await expect(db.insert(sourceMaps).values({ appId: app.id, filename: "x.map", checksum: "x" }).execute()).rejects.toThrow();
  });

  it("rejects issue and source-map writes waiting on app deactivation", async () => {
    const app = await appOf(await projectId(), "frontend");
    await appSdkDAO.rotateToken(app.id);
    const connection = await db.$client.reserve();
    try {
      await connection`BEGIN`;
      await connection`UPDATE apps SET active = false WHERE id = ${app.id}`;
      const issue = issueOf(app.id);
      const map = sourceMapDAO.create(app.id, [{ release: "v", dist: null, filename: "x.map", debugId: null, checksum: "x" }]).execute();
      let waiting = 0;
      for (let i = 0; i < 100 && waiting < 2; i++) {
        const [row] = await db.$client`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND (query LIKE '%active_apps%' OR query LIKE '%app_sdks%')`;
        waiting = row.count;
        if (waiting < 2) await Bun.sleep(10);
      }
      expect(waiting).toBeGreaterThanOrEqual(2);
      await connection`COMMIT`;
      expect(await issue).toBeUndefined();
      expect(await map).toEqual([]);
    } finally {
      await connection`ROLLBACK`;
      connection.release();
    }
  });
  it("creates, finds, renames and rotates the key of an app", async () => {
    const project = await projectId();
    const app = await appOf(project, "frontend");
    expect(app).toMatchObject({ projectId: project, platform: "frontend" });
    expect(app.publicKey).toMatch(/^[0-9a-f]{32}$/);
    expect(await appDAO.findById(app.id)).toMatchObject({
      ...app,
      logConfig: null,
    });
    expect(await appDAO.update(app.id, { name: "b" })).toMatchObject({
      name: "b",
    });
    expect(
      await appDAO.update(crypto.randomUUID(), { name: "b" }),
    ).toBeUndefined();

    const rotated = (await appDAO.rotatePublicKey(app.id))!;
    expect(rotated.oldPublicKey).toBe(app.publicKey);
    expect(rotated.publicKey).not.toBe(app.publicKey);
    expect(await appDAO.findByPublicKey(app.publicKey)).toBeUndefined();
    expect(await appDAO.findByPublicKey(rotated.publicKey)).toMatchObject({
      id: app.id,
      projectId: project,
      logConfig: null,
    });
  });

  it("lists any number of a project's apps a page at a time", async () => {
    const project = await projectId();
    await db.insert(apps).values(
      Array.from({ length: 250 }, (_, i) => ({
        projectId: project,
        name: `app-${i}`,
        platform: "service" as const,
      })),
    );
    // No cap: one more still goes in.
    await appOf(project);
    const seen: string[] = [];
    for (let cursor: string | undefined; ;) {
      const page = await appDAO.listByProject(project, { limit: 200, cursor });
      seen.push(...page.map(({ id }) => id));
      cursor = page.at(-1)?.id;
      if (page.length < 200) break;
    }
    expect(seen).toHaveLength(251);
    expect(seen).toEqual([...new Set(seen)].sort());
  });

  it("lists only the apps of one platform when asked", async () => {
    const project = await projectId();
    const ai = await appOf(project, "ai");
    await appOf(project, "backend");
    expect((await appDAO.listByProject(project, { platform: "ai" })).map(({ id }) => id)).toEqual([ai.id]);
    expect(await appDAO.listByProject(project)).toHaveLength(2);
  });

  it("counts an app's open issues up to 1000", async () => {
    const app = await appOf(await projectId());
    await db.insert(issues).values(
      Array.from({ length: 1001 }, (_, i) => ({
        appId: app.id,
        fingerprint: String(i),
        lastSeen: new Date().toISOString(),
      })),
    );
    await issueOf(app.id).then(() =>
      db
        .update(issues)
        .set({ status: "resolved" })
        .where(eq(issues.fingerprint, "0")),
    );
    expect(await appDAO.listByProject(app.projectId)).toEqual([
      { ...app, openIssues: 1000 },
    ]);
  });

  it("deletes each app once across concurrent deletes", async () => {
    const project = await projectId();
    const ids = (
      await Promise.all([1, 2, 3].map(() => appOf(project, "frontend")))
    ).map(({ id }) => id);
    await appSdkDAO.rotateToken(ids[0]!);
    const deleted = await Promise.all([
      appDAO.delete(ids[0]!, project),
      appDAO.delete(ids[0]!, project),
      ...ids.slice(1).map((id) => appDAO.delete(id, project)),
    ]);
    expect(
      deleted
        .flat()
        .map(({ id }) => id)
        .sort(),
    ).toEqual(ids.toSorted());
    // The keys `forgetApps` retires, the SDK token's hash included.
    expect(deleted.flat().find(({ id }) => id === ids[0])!.tokenHash).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("queues an app's jobs only when its delete removes the row", async () => {
    const app = await appOf(await projectId());
    const queued = () =>
      db
        .select({
          name: sql<string>`${jobRows.name}`,
          payload: sql<unknown>`${jobRows.payload}`,
          delayed: sql<boolean>`${jobRows.runAfter} > now() + interval '59 minutes'`,
        })
        .from(jobRows)
        .where(sql`${jobRows.payload}->>'appId' = ${app.id}`)
        .orderBy(jobRows.name);

    // Another project's app: kept, and nothing queued.
    expect(
      await appDAO.delete(app.id, await projectId(), 3_600_000),
    ).toEqual([]);
    expect(await appDAO.findById(app.id)).toBeDefined();
    expect(await queued()).toEqual([]);

    expect(await appDAO.delete(app.id, app.projectId, 3_600_000)).toEqual([
      { id: app.id, publicKey: app.publicKey, tokenHash: null },
    ]);
    expect(await appDAO.findById(app.id)).toBeUndefined();
    const both = [
      { name: "app.delete", payload: { appId: app.id, projectId: app.projectId }, delayed: false },
      {
        name: "app.purge",
        payload: { projectId: app.projectId, appId: app.id },
        delayed: true,
      },
    ];
    expect(await queued()).toEqual(both);

    // A repeat, purge asked or not, deletes and queues nothing.
    expect(await appDAO.delete(app.id, app.projectId, 0)).toEqual([]);
    expect(await queued()).toEqual(both);
  });

  it("queues no purge for a delete without one", async () => {
    const app = await appOf(await projectId());
    await appDAO.delete(app.id, app.projectId);
    expect(
      await db
        .select({ name: jobRows.name })
        .from(jobRows)
        .where(sql`${jobRows.payload}->>'appId' = ${app.id}`),
    ).toEqual([{ name: "app.delete" }]);
  });

  it("deletes a deleted project's apps one at a time, each with its job and the cursor", async () => {
    const project = await projectId();
    const [first, second] = [await appOf(project), await appOf(project)];
    await projectDAO.delete(project);
    const [job] = await db
      .insert(jobRows)
      .values({ name: "project.delete", payload: { projectId: project } })
      .returning({
        id: jobRows.id,
        attempts: jobRows.attempts,
        cursor: jobRows.cursor,
      });
    const claim = job!;

    // A worker whose claim lapsed deletes nothing.
    expect(
      await appDAO.deleteNext(project, { ...claim, attempts: 1 }),
    ).toBeUndefined();
    expect(await appDAO.findById(first.id)).toBeDefined();

    const step = await appDAO.deleteNext(project, claim);
    expect(step).toEqual({
      cursor: first.id,
      publicKey: expect.any(String),
      tokenHash: null,
    });
    expect(await appDAO.findById(first.id)).toBeUndefined();
    const queued = () =>
      db
        .select({ payload: jobRows.payload })
        .from(jobRows)
        .where(sql`${jobRows.payload}->>'appId' = ${first.id}`);
    expect(await queued()).toEqual([{ payload: { appId: first.id, projectId: project } }]);

    // The second app went by another delete: none is left.
    await appDAO.delete(second.id, project);
    claim.cursor = step!.cursor;
    expect(await appDAO.deleteNext(project, claim)).toEqual({
      cursor: null,
      publicKey: null,
      tokenHash: null,
    });
  });

  it("deletes an app only from its own project", async () => {
    const app = await appOf(await projectId());
    expect(await appDAO.delete(app.id, await projectId())).toEqual([]);
    expect(await appDAO.findById(app.id)).toBeDefined();
  });

  it("deletes a deleted app's issues a page at a time, and gives it no more", async () => {
    const app = await appOf(await projectId());
    await db.insert(issues).values(
      Array.from({ length: 1500 }, (_, i) => ({
        appId: app.id,
        fingerprint: `f${i}`,
        lastSeen: new Date().toISOString(),
      })),
    );
    await appDAO.delete(app.id, app.projectId);
    expect(await appDAO.deleteIssues(app.id)).toHaveLength(1000);
    expect(await appDAO.deleteIssues(app.id)).toHaveLength(500);
    expect(await appDAO.deleteIssues(app.id)).toHaveLength(0);
    expect(await issueOf(app.id)).toBeUndefined();
  });

  it("leaves a deleted project's apps dead until the job deletes them", async () => {
    const project = await projectId();
    const app = await appOf(project, "frontend");
    const { token } = (await appSdkDAO.rotateToken(app.id))!;
    const tokenHash = Bun.SHA256.hash(token, "hex");
    await alertRuleDAO.create(
      {
        appId: app.id,
        name: "errors",
        trigger: "threshold",
        metric: "error_count",
        operator: ">",
        threshold: 1,
        windowSeconds: 60,
      },
      [],
    );
    expect(await appDAO.findByPublicKey(app.publicKey)).toBeDefined();
    expect(await appSdkDAO.findByTokenHash(tokenHash)).toBeDefined();
    expect(await alertRuleDAO.listEnabled(app.id, "threshold")).toHaveLength(1);

    await projectDAO.delete(project);

    expect(await appDAO.findByPublicKey(app.publicKey)).toBeUndefined();
    expect(await appSdkDAO.findByTokenHash(tokenHash)).toBeUndefined();
    expect(await alertRuleDAO.listEnabled(app.id, "threshold")).toEqual([]);
    expect(
      await appDAO.create({
        projectId: project,
        name: "b",
        platform: "service",
      }),
    ).toBeUndefined();
    expect((await appDAO.delete(app.id, project)).map(({ id }) => id)).toEqual([
      app.id,
    ]);
  });
});

describe("appServiceDAO", () => {
  it("returns the current key when a rotation commits during a log-config save", async () => {
    const app = await appOf(await projectId());
    await appServiceDAO.set(app.id, { logConfig });
    const connection = await db.$client.reserve();
    try {
      await connection`BEGIN`;
      const [rotated] = await connection`UPDATE apps SET public_key = gen_random_uuid() WHERE id = ${app.id} RETURNING replace(public_key::text, '-', '') AS key`;
      const save = appServiceDAO.set(app.id, { logConfig: { ...logConfig, version: 2 } });
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i++) {
        const [row] = await db.$client`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%app_services%'`;
        waiting = row.count > 0;
        if (!waiting) await Bun.sleep(10);
      }
      expect(waiting).toBe(true);
      await connection`COMMIT`;
      expect((await save).publicKey).toBe(rotated.key);
    } finally {
      await connection`ROLLBACK`;
      connection.release();
    }
  });
  it("keeps log setups to service apps", async () => {
    const project = await projectId();
    const service = await appOf(project);
    const saved = await appServiceDAO.set(service.id, { logConfig });
    expect(saved).toMatchObject({
      logConfig,
      publicKey: service.publicKey,
    });
    expect(await appDAO.findByPublicKey(service.publicKey)).toMatchObject({
      logConfig,
    });

    const sdk = await appOf(project, "backend");
    await expect(appServiceDAO.set(sdk.id, { logConfig })).rejects.toThrow();
    await expect(
      appServiceDAO.set(crypto.randomUUID(), { logConfig }),
    ).rejects.toThrow();
  });
});

describe("appAiDAO", () => {
  const aiConfig = {
    contentMode: "redacted" as const,
    redactions: ["\\d{16}"],
    prices: [{ model: "acme-1", inputPerMTok: 1, outputPerMTok: 2 }],
  };

  it("creates an ai app that can ingest errors, and keeps AI setup to ai apps", async () => {
    const project = await projectId();
    const ai = await appOf(project, "ai");
    expect(ai.platform).toBe("ai");
    expect(await appDAO.findByPublicKey(ai.publicKey)).toMatchObject({
      platform: "ai",
      aiConfig: null,
    });

    const saved = await appAiDAO.set(ai.id, { aiConfig });
    expect(saved).toMatchObject({ aiConfig, publicKey: ai.publicKey });
    expect(await appDAO.findById(ai.id)).toMatchObject({ aiConfig });
    expect(await appDAO.findByPublicKey(ai.publicKey)).toMatchObject({
      aiConfig,
    });

    const sdk = await appOf(project, "backend");
    await expect(appAiDAO.set(sdk.id, { aiConfig })).rejects.toThrow();
    await expect(
      appAiDAO.set(crypto.randomUUID(), { aiConfig }),
    ).rejects.toThrow();
  });

  it("gives an ai app its default metric cards and no source map token", async () => {
    const ai = await appOf(await projectId(), "ai");
    const cards = await db.execute(
      sql`select metric from metric_cards where app_id = ${ai.id} order by position`,
    );
    expect([...cards].map((row) => row.metric)).toEqual([
      "llm_cost",
      "llm_latency",
      "llm_tokens",
      "failure_rate",
    ]);
    expect(await appSdkDAO.rotateToken(ai.id)).toBeNull();
  });
});

describe("appSdkDAO", () => {
  it("rotates an SDK app's token, and gives a service app none", async () => {
    const project = await projectId();
    const app = await appOf(project, "frontend");
    const first = (await appSdkDAO.rotateToken(app.id))!;
    expect(first.token).toMatch(/^smt_/);
    expect(first.oldTokenHash).toBeNull();
    const second = (await appSdkDAO.rotateToken(app.id))!;
    expect(second.oldTokenHash).toBe(Bun.SHA256.hash(first.token, "hex"));
    expect(await appSdkDAO.findToken(app.id)).toEqual({
      tokenPrefix: second.token.slice(0, 8),
      lastUsedAt: null,
    });
    expect(
      await appSdkDAO.findByTokenHash(Bun.SHA256.hash(first.token, "hex")),
    ).toBeUndefined();
    const service = await appOf(project);
    expect(await appSdkDAO.rotateToken(service.id)).toBeNull();
    expect(await appSdkDAO.findToken(service.id)).toBeUndefined();
    // The platform check refuses a service app's SDK row outright.
    await expect(
      db
        .insert(appSdks)
        .values({
          appId: service.id,
          platform: "service",
          tokenHash: "h",
          tokenPrefix: "smt_",
        })
        .execute(),
    ).rejects.toThrow();
    expect(await appSdkDAO.rotateToken(crypto.randomUUID())).toBeUndefined();
  });

  it("finds an app by token hash and records its use at most once a minute", async () => {
    const app = await appOf(await projectId(), "frontend");
    const { token } = (await appSdkDAO.rotateToken(app.id))!;
    expect(
      await appSdkDAO.findByTokenHash(Bun.SHA256.hash(token, "hex")),
    ).toEqual({ appId: app.id });

    await appSdkDAO.touchLastUsed(app.id);
    const used = (await appSdkDAO.findToken(app.id))?.lastUsedAt;
    expect(used).toBeString();
    await appSdkDAO.touchLastUsed(app.id);
    expect((await appSdkDAO.findToken(app.id))?.lastUsedAt).toBe(used);

    await appSdkDAO.rotateToken(app.id);
    expect((await appSdkDAO.findToken(app.id))?.lastUsedAt).toBeNull();
  });
});

describe("sourceMapDAO", () => {
  it("stores maps for an SDK app, none once it is deleted", async () => {
    const app = await appOf(await projectId(), "frontend");
    await appSdkDAO.rotateToken(app.id);
    const map = (release: string) => ({
      release,
      dist: null,
      filename: "a.js.map",
      debugId: null,
      checksum: "c",
    });
    expect(await sourceMapDAO.create(app.id, [map("1")])).toHaveLength(1);
    expect(await sourceMapDAO.find(app.id, "1", [], ["a.js"])).toHaveLength(1);

    await appDAO.delete(app.id, app.projectId);
    expect(await sourceMapDAO.create(app.id, [map("2")])).toEqual([]);
    // The rows are left for the app delete job.
    expect(await sourceMapDAO.deleteByApp(app.id)).toHaveLength(1);
    expect(await sourceMapDAO.find(app.id, "1", [], ["a.js"])).toEqual([]);
  });

  it("stores sources_checksum, returns it from find, and a re-upload without sources clears it", async () => {
    const app = await appOf(await projectId(), "frontend");
    await appSdkDAO.rotateToken(app.id);
    const map = { release: "1", dist: null, filename: "a.js.map", debugId: null, checksum: "c" };
    await sourceMapDAO.create(app.id, [{ ...map, sourcesChecksum: "s1" }]);
    expect((await sourceMapDAO.find(app.id, "1", [], ["a.js"]))[0]!.sourcesChecksum).toBe("s1");
    await sourceMapDAO.create(app.id, [{ ...map, sourcesChecksum: "s2" }]);
    expect((await sourceMapDAO.find(app.id, "1", [], ["a.js"]))[0]!.sourcesChecksum).toBe("s2");
    await sourceMapDAO.create(app.id, [map]);
    expect((await sourceMapDAO.find(app.id, "1", [], ["a.js"]))[0]!.sourcesChecksum).toBeNull();
  });

  it("deletes an app's maps 1000 at a time", async () => {
    const app = await appOf(await projectId(), "frontend");
    await appSdkDAO.rotateToken(app.id);
    await sourceMapDAO.create(
      app.id,
      Array.from({ length: 1001 }, (_, index) => ({
        release: "1",
        dist: null,
        filename: `${index}.js.map`,
        debugId: null,
        checksum: "c",
      })),
    );

    expect(await sourceMapDAO.deleteByApp(app.id)).toHaveLength(1000);
    expect(await sourceMapDAO.deleteByApp(app.id)).toHaveLength(1);
    expect(await sourceMapDAO.deleteByApp(app.id)).toHaveLength(0);
  });

  it("stores a bundle with more maps than Postgres has bind parameters in one statement", async () => {
    const app = await appOf(await projectId(), "frontend");
    await appSdkDAO.rotateToken(app.id);
    const rows = await sourceMapDAO.create(
      app.id,
      Array.from({ length: 70_000 }, (_, i) => ({
        release: "big",
        dist: null,
        filename: `${i}.js.map`,
        debugId: null,
        checksum: "c",
      })),
    );
    expect(rows).toHaveLength(70_000);
  });

  it("moves a re-uploaded map to its new debug ID", async () => {
    const app = await appOf(await projectId(), "frontend");
    await appSdkDAO.rotateToken(app.id);
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    for (const debugId of [first, second])
      await sourceMapDAO.create(app.id, [
        {
          release: "1",
          dist: null,
          filename: "a.js.map",
          debugId,
          checksum: "c",
        },
      ]);
    expect(await sourceMapDAO.find(app.id, "", [first], [])).toEqual([]);
    expect(await sourceMapDAO.find(app.id, "", [second], [])).toHaveLength(1);
    // Still one map under the release: the upload moved, it did not copy.
    expect(await sourceMapDAO.find(app.id, "1", [], ["a.js"])).toHaveLength(1);
  });

  it("finds the maps a frame's file or debug ID can use", async () => {
    const app = await appOf(await projectId(), "frontend");
    await appSdkDAO.rotateToken(app.id);
    const debugId = crypto.randomUUID();
    await sourceMapDAO.create(app.id, [
      ...[
        "~/static/app.js.map",
        "C:\\build\\vendor.js.map",
        "other.js.map",
      ].map((filename) => ({
        release: "1",
        dist: null,
        filename,
        debugId: null,
        checksum: "c",
      })),
      {
        release: "0",
        dist: null,
        filename: "x.js.map",
        debugId,
        checksum: "c",
      },
    ]);
    const files = async (basenames: string[], debugIds: string[] = []) =>
      (await sourceMapDAO.find(app.id, "1", debugIds, basenames))
        .map(({ filename }) => filename)
        .sort();

    expect(await files(["app.js", "vendor.js"])).toEqual([
      "C:\\build\\vendor.js.map",
      "~/static/app.js.map",
    ]);
    expect(await files(["static"])).toEqual([]);
    expect(await files([], [debugId])).toEqual(["x.js.map"]);
  });
});
