import { db } from "db";
import { jobs as jobRows } from "db/schema/jobs";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import type { JobName, JobPayloads } from "../protocol/jobs";
import { observability } from "../observability";

/**
 * A claimed job: its row, this claim's number, and how far it got. A step
 * that moves the cursor matches the id and the claim in its own statement,
 * so it commits with the cursor, and a worker whose claim lapsed does
 * nothing.
 */
export type JobClaim = { id: string; attempts: number; cursor: string | null };

/** Each job's function, by name: all of them live in ./handlers.ts. */
export type JobHandlers = {
  [N in JobName]: (payload: JobPayloads[N], job: JobClaim) => Promise<void>;
};

/**
 * The background jobs, kept in the `jobs` table. A job is queued by the DAO
 * statement that makes its change, selected from the rows it changed: it
 * commits or rolls back with the change, and a change that touches no row
 * queues nothing. `start` runs the jobs on this process, any number of
 * which may run them: a claim takes the next due job with `SKIP LOCKED`, so
 * each goes to one worker.
 *
 * A claim leases the job for 60 s (it moves `run_after` past the lease),
 * renewed every 20 s while it runs. Done, the job is deleted; failed, it is
 * due again after 5 s, doubling up to 5 minutes; and if its worker dies, it
 * is due again once the lease lapses. A job may so run more than once: each
 * must be safe to repeat, and one that walks rows keeps its cursor in its
 * row, so a rerun goes on from the last step that committed.
 */
export class JobQueue {
  #stopped = false;
  #wake = new EventTarget();
  #workers: Promise<void>[] = [];
  #listening?: { unlisten(): Promise<void> };

  /** Runs the jobs here, `JOB_CONCURRENCY` (default 4) at a time. */
  async start(handlers: JobHandlers) {
    this.#stopped = false;
    // Every insert notifies at commit (migration jobs_notify): the idle
    // workers claim at once instead of waiting for their next check.
    this.#listening = await db.$client.listen("jobs", () =>
      this.#wake.dispatchEvent(new Event("job")),
    );
    this.#workers = Array.from(
      { length: Number(process.env.JOB_CONCURRENCY) || 4 },
      () => this.#work(handlers),
    );
  }

  /** Stops claiming, and waits for the jobs running here. */
  async stop() {
    this.#stopped = true;
    this.#wake.dispatchEvent(new Event("job"));
    await this.#listening?.unlisten();
    await Promise.all(this.#workers.splice(0));
  }

  async #work(handlers: JobHandlers) {
    while (!this.#stopped) {
      // Listening before the queries, so a job queued meanwhile is not missed.
      const idle = new AbortController();
      this.#wake.addEventListener("job", () => idle.abort(), {
        once: true,
        signal: idle.signal,
      });
      try {
        const [job] = await db
          .update(jobRows)
          .set({
            runAfter: sql`now() + interval '60 seconds'`,
            attempts: sql`${jobRows.attempts} + 1`,
          })
          .where(
            inArray(
              jobRows.id,
              db
                .select({ id: jobRows.id })
                .from(jobRows)
                .where(lte(jobRows.runAfter, sql`now()`))
                .orderBy(jobRows.runAfter)
                .limit(1)
                .for("update", { skipLocked: true }),
            ),
          )
          .returning({
            id: jobRows.id,
            name: jobRows.name,
            payload: jobRows.payload,
            attempts: jobRows.attempts,
            cursor: jobRows.cursor,
          });
        if (job) {
          await this.#run(handlers, job);
          continue;
        }
        // Nothing due: wait until the next job is due, at most a minute (a
        // missed notification, a lease that lapses), or until one is queued.
        const [next] = await db
          .select({
            ms: sql<
              number | null
            >`(extract(epoch from min(${jobRows.runAfter}) - now()) * 1000)::float8`,
          })
          .from(jobRows);
        await new Promise<void>((resolve) => {
          if (idle.signal.aborted) return resolve();
          const timer = setTimeout(
            resolve,
            Math.min(Math.max(next?.ms ?? 60_000, 0), 60_000),
          );
          idle.signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      } catch (err) {
        console.error(
          "[jobs] Worker failed, retrying in 5 s:",
          err instanceof Error ? err.message : err,
        );
        observability.report(err);
        await Bun.sleep(5_000);
      } finally {
        idle.abort();
      }
    }
  }

  async #run(
    handlers: JobHandlers,
    job: JobClaim & { name: JobName; payload: unknown },
  ) {
    // This claim's row: once the lease lapsed and another worker claimed
    // the job, this one no longer renews, deletes or reschedules it.
    const claimed = and(
      eq(jobRows.id, job.id),
      eq(jobRows.attempts, job.attempts),
    );
    const lease = setInterval(
      () =>
        void db
          .update(jobRows)
          .set({ runAfter: sql`now() + interval '60 seconds'` })
          .where(claimed)
          .catch((err) =>
            {
              console.error(
                `[jobs] Lease of ${job.name} ${job.id} not renewed:`,
                err instanceof Error ? err.message : err,
              );
              observability.report(err);
            },
          ),
      20_000,
    );
    try {
      await handlers[job.name](job.payload as never, job);
      await db.delete(jobRows).where(claimed);
    } catch (err) {
      console.error(
        `[jobs] ${job.name} ${job.id} failed (attempt ${job.attempts}):`,
        err instanceof Error ? err.message : err,
      );
      observability.report(err);
      await db
        .update(jobRows)
        .set({
          runAfter: sql`now() + ${Math.min(5_000 * 2 ** (job.attempts - 1), 300_000)} * interval '1 millisecond'`,
          lastError: err instanceof Error ? err.message : String(err),
        })
        .where(claimed);
    } finally {
      clearInterval(lease);
    }
  }
}

export const jobs = new JobQueue();
