import { db } from "db";
import { jobs } from "db/schema/jobs";
import { and, desc, gte, lt } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { whereNotNull } from "db/utils";

export const jobDAO = {
  /**
   * The jobs on their third claim or later (so failed, or their worker died,
   * at least twice), newest first, a page at a time, for the admin list.
   * They keep retrying (backend/jobs): the list shows what is stuck and why.
   * Read from `jobs_failing_index`, whose predicate is this filter.
   */
  listFailing: (page: { cursor?: string; limit?: number }) =>
    db
      .select({
        id: jobs.id,
        name: jobs.name,
        payload: jobs.payload,
        attempts: jobs.attempts,
        runAfter: jobs.runAfter,
        lastError: jobs.lastError,
      })
      .from(jobs)
      .where(and(gte(jobs.attempts, 3), whereNotNull(lt, jobs.id, page.cursor)))
      .orderBy(desc(jobs.id))
      .limit(cursorLimit(page.limit)),
};
