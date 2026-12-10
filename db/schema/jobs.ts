import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import type { JobName, JobPayloads } from "backend/protocol/jobs";

// Background jobs (backend/jobs). A job is inserted by the statement that
// makes its change, so it commits or rolls back with it. `run_after` is both
// when the job is due and its lease: a worker that claims it moves it past
// the lease, so it is due again only if that worker stops renewing it.
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    name: text("name").$type<JobName>().notNull(),
    payload: jsonb("payload").$type<JobPayloads[JobName]>().notNull(),
    runAfter: isoTimestamp("run_after")
      .notNull()
      .default(sql`now()`),
    // Each claim's own number: a worker whose lease lapsed and was claimed
    // again no longer touches the row.
    attempts: integer("attempts").notNull().default(0),
    // How far the job got: the last row a step handled, moved by the step's
    // own statement, so a rerun goes on from the last committed step.
    cursor: text("cursor"),
    // The last failure's message, for the admin list of failing jobs.
    lastError: text("last_error"),
  },
  (t) => [
    index().on(t.runAfter),
    // A project's jobs: a copy's duplicate job, for its progress.
    index("jobs_project_id_index").on(sql`(${t.payload}->>'projectId')`),
    // The failing jobs, newest first, for the admin list.
    index("jobs_failing_index")
      .on(t.id.desc())
      .where(sql`${t.attempts} >= 3`),
  ],
);
