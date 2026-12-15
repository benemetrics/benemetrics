import { describe, expect, it } from "bun:test";
import { db } from "db";
import type { Platform } from "shared/apps";
import type { MetricCardSpec } from "shared/metric-cards";
import { projectDAO } from "db/dao/projects";
import { appDAO } from "db/dao/apps";
import { metricCardDAO } from "db/dao/metric-cards";
import { apps } from "db/schema/apps";
import { jobs as jobRows } from "db/schema/jobs";
import { eq, sql } from "drizzle-orm";

const appOf = async (platform: Platform) =>
  (await appDAO.create({
    projectId: (await projectDAO.create({ name: "p" })).id,
    name: "a",
    platform,
  }))!;

const labels = async (appId: string) =>
  (await metricCardDAO.list(appId)).map(({ label }) => label);

const spec: MetricCardSpec = {
  label: "Queue",
  metric: "queue_depth",
  dimension: null,
  summary: "latest",
  format: "number",
  suffix: "",
};

describe("metricCardDAO", () => {
  it("creates each platform's default cards with the app, in order", async () => {
    for (const [platform, expected] of [
      ["frontend", ["LCP", "INP", "CLS"]],
      ["mobile", ["Cold start", "Warm start", "Slow frames", "Frozen frames"]],
      ["backend", ["p95 latency", "Failure rate", "Requests/min"]],
      ["service", []],
    ] as const)
      expect(await labels((await appOf(platform)).id)).toEqual([...expected]);
    const [lcp] = await metricCardDAO.list((await appOf("frontend")).id);
    expect(lcp).toMatchObject({
      position: 1,
      label: "LCP",
      metric: "lcp",
      dimension: null,
      summary: "p75",
      format: "duration",
      suffix: "",
    });
  });

  it("appends a card after the last, and none past 12", async () => {
    const app = await appOf("frontend");
    const added = (await metricCardDAO.create(app.id, spec))!;
    expect(added).toMatchObject({ ...spec, position: 4 });
    for (let i = 0; i < 8; i++) await metricCardDAO.create(app.id, spec);
    expect(await metricCardDAO.create(app.id, spec)).toBeUndefined();
    expect(await metricCardDAO.list(app.id)).toHaveLength(12);
  });

  it("edits, moves and removes a card only within its app", async () => {
    const app = await appOf("frontend");
    const other = await appOf("frontend");
    const [lcp] = await metricCardDAO.list(app.id);
    expect(
      await metricCardDAO.update(other.id, lcp!.id, { label: "x" }),
    ).toBeUndefined();
    expect(
      await metricCardDAO.update(app.id, lcp!.id, {
        label: "Paint",
        position: 10,
      }),
    ).toMatchObject({
      id: lcp!.id,
      label: "Paint",
      position: 10,
      metric: "lcp",
    });
    expect(await labels(app.id)).toEqual(["INP", "CLS", "Paint"]);

    await metricCardDAO.delete(other.id, lcp!.id);
    expect(await labels(app.id)).toEqual(["INP", "CLS", "Paint"]);
    await metricCardDAO.delete(app.id, lcp!.id);
    expect(await labels(app.id)).toEqual(["INP", "CLS"]);
  });

  it("resets to the platform's defaults, none for a service", async () => {
    const app = await appOf("frontend");
    await metricCardDAO.create(app.id, spec);
    expect(
      (await metricCardDAO.reset(app.id)).map(({ label }) => label),
    ).toEqual(["LCP", "INP", "CLS"]);
    expect(await labels(app.id)).toEqual(["LCP", "INP", "CLS"]);

    const service = await appOf("service");
    await metricCardDAO.create(service.id, spec);
    expect(await metricCardDAO.reset(service.id)).toEqual([]);
    expect(await labels(service.id)).toEqual([]);
  });

  it("gives a duplicated project's apps their platform's default cards", async () => {
    const source = await projectDAO.create({ name: "s" });
    await appDAO.create({
      projectId: source.id,
      name: "web",
      platform: "frontend",
    });
    const copy = (await projectDAO.duplicate(source.id, {}))!;
    const job = await db
      .select({
        id: jobRows.id,
        attempts: jobRows.attempts,
        cursor: jobRows.cursor,
      })
      .from(jobRows)
      .where(sql`${jobRows.payload}->>'projectId' = ${copy.id}`)
      .then(([row]) => row!);
    await projectDAO.copyApps(source.id, copy.id, job);
    const [copied] = await db
      .select({ id: apps.id })
      .from(apps)
      .where(eq(apps.projectId, copy.id));
    expect(await labels(copied!.id)).toEqual(["LCP", "INP", "CLS"]);
  });
});
