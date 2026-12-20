import { describe, expect, it, spyOn } from "bun:test";
import { db } from "db";
import { jobs as jobRows } from "db/schema/jobs";
import { JobQueue, type JobHandlers } from "backend/jobs";
import { observability } from "backend/observability";
import { jobDAO } from "db/dao/jobs";
import { requiredRow } from "db/utils";
import { eq, sql } from "drizzle-orm";

// Workers whose `app.delete` runs `run`; the other jobs are not queued here.
const workers = async (run: (appId: string) => Promise<void>) => {
  const queue = new JobQueue();
  const unused = () => Promise.reject(new Error("not queued"));
  await queue.start({
    "app.delete": ({ appId }) => run(appId),
    "app.purge": unused,
    "issue.suggest": unused,
    "project.delete": unused,
    "project.duplicate": unused,
  } satisfies JobHandlers);
  return queue;
};

// An app delete job, due in `delayMs`, as a DAO statement would queue it.
const enqueue = (appId: string, delayMs = 0) =>
  db.insert(jobRows).values({
    name: "app.delete",
    payload: { appId },
    runAfter: sql`now() + ${delayMs} * interval '1 millisecond'`,
  });

const until = async (done: () => boolean | Promise<boolean>) => {
  for (const end = Date.now() + 5_000; !(await done()); await Bun.sleep(20))
    if (Date.now() > end) throw new Error("timed out");
};

const rowOf = (appId: string) =>
  db
    .select({
      attempts: jobRows.attempts,
      lastError: jobRows.lastError,
      dueIn: sql<number>`extract(epoch from ${jobRows.runAfter} - now())::float8`,
    })
    .from(jobRows)
    .where(sql`${jobRows.payload}->>'appId' = ${appId}`)
    .then(([row]) => row);

describe("JobQueue", () => {
  it("runs a queued job once, at once, and deletes it", async () => {
    const ran: string[] = [];
    const queue = await workers(async (appId) => void ran.push(appId));
    try {
      const appId = crypto.randomUUID();
      await enqueue(appId);
      await until(() => ran.length === 1);
      await until(async () => (await rowOf(appId)) === undefined);
      expect(ran).toEqual([appId]);
    } finally {
      await queue.stop();
    }
  });

  it("runs a delayed job once it is due", async () => {
    const ran: string[] = [];
    const queue = await workers(async (appId) => void ran.push(appId));
    try {
      const appId = crypto.randomUUID();
      await enqueue(appId, 400);
      await Bun.sleep(150);
      expect(ran).toEqual([]);
      await until(() => ran.length === 1);
    } finally {
      await queue.stop();
    }
  });

  it("puts a failed job back 5 s later, counting its attempts and keeping its error", async () => {
    const queue = await workers(() => Promise.reject(new Error("down")));
    try {
      const appId = crypto.randomUUID();
      await enqueue(appId);
      await until(async () => (await rowOf(appId))?.lastError === "down");
      const row = (await rowOf(appId))!;
      expect(row.attempts).toBe(1);
      expect(row.dueIn).toBeGreaterThan(4);
      expect(row.dueIn).toBeLessThanOrEqual(5);
    } finally {
      await queue.stop();
      await db.delete(jobRows);
    }
  });

  it("reports a failed job's error once per attempt", async () => {
    const failure = new Error("down");
    const report = spyOn(observability, "report").mockReturnValue();
    const queue = await workers(() => Promise.reject(failure));
    try {
      const appId = crypto.randomUUID();
      await enqueue(appId);
      await until(async () => (await rowOf(appId))?.lastError === "down");
      expect(report).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledWith(failure);
    } finally {
      await queue.stop();
      await db.delete(jobRows);
      report.mockRestore();
    }
  });

  it("gives each job to one worker, and waits for them on stop", async () => {
    const ran: string[] = [];
    const queue = await workers(async (appId) => {
      await Bun.sleep(10);
      ran.push(appId);
    });
    const appIds = Array.from({ length: 30 }, () => crypto.randomUUID());
    await Promise.all(appIds.map((appId) => enqueue(appId)));
    await until(() => ran.length === 30);
    await queue.stop();
    expect(ran.toSorted()).toEqual(appIds.toSorted());
    expect(await db.$count(jobRows, eq(jobRows.name, "app.delete"))).toBe(0);
  });

  it("takes back a job whose worker stopped renewing its lease", async () => {
    const appId = crypto.randomUUID();
    // Claimed twice before, by workers that died: the lease has lapsed.
    await db.insert(jobRows).values({
      name: "app.delete",
      payload: { appId },
      attempts: 2,
      runAfter: sql`now() - interval '1 second'`,
    });
    const ran: string[] = [];
    const queue = await workers(async (id) => void ran.push(id));
    try {
      await until(() => ran.length === 1);
      expect(ran).toEqual([appId]);
    } finally {
      await queue.stop();
    }
  });
});

describe("jobDAO.listFailing", () => {
  it("lists the jobs on their third claim or later, newest first, a page at a time", async () => {
    // Inserted oldest first, none due: no worker runs here.
    const ids: string[] = [];
    for (const attempts of [1, 3, 5]) {
      const [row] = await db
        .insert(jobRows)
        .values({
          name: "app.delete",
          payload: { appId: crypto.randomUUID() },
          attempts,
          lastError: attempts > 1 ? "down" : null,
          runAfter: sql`now() + interval '1 hour'`,
        })
        .returning({ id: jobRows.id });
      ids.push(requiredRow(row).id);
    }
    // Each listed job as [its insert order, attempts, last error].
    const ours = async (page: { cursor?: string }) =>
      (await jobDAO.listFailing({ limit: 200, ...page }))
        .filter(({ id }) => ids.includes(id))
        .map(({ id, attempts, lastError }) => [ids.indexOf(id), attempts, lastError]);

    expect(await ours({})).toEqual([
      [2, 5, "down"],
      [1, 3, "down"],
    ]);
    // After a cursor: the older ones only. The first claim never lists.
    expect(await ours({ cursor: ids[2] })).toEqual([[1, 3, "down"]]);
  });
});
