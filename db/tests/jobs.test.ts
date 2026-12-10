import { describe, expect, it } from "bun:test";
import { db } from "db";
import { jobs as jobRows } from "db/schema/jobs";
import { JobQueue, type JobHandlers } from "backend/jobs";
import { eq, sql } from "drizzle-orm";

// Workers whose `app.delete` runs `run`; the other jobs are not queued here.
const workers = async (run: (appId: string) => Promise<void>) => {
  const queue = new JobQueue();
  const unused = () => Promise.reject(new Error("not queued"));
  await queue.start({
    "app.delete": ({ appId }) => run(appId),
    "app.purge": unused,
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

  it("puts a failed job back 5 s later, counting its attempts", async () => {
    const queue = await workers(() => Promise.reject(new Error("down")));
    try {
      const appId = crypto.randomUUID();
      await enqueue(appId);
      await until(async () => (await rowOf(appId))?.attempts === 1);
      await until(async () => (await rowOf(appId))!.dueIn > 4);
    } finally {
      await queue.stop();
      await db.delete(jobRows);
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
