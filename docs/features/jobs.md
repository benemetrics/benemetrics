# Background jobs

Work that a request starts but cannot bound runs as a background job:
copying a duplicated project's apps, deleting a deleted project's apps,
deleting a deleted app's issues and source maps, and purging stored data.
The jobs live in Postgres, in the `jobs` table, not on NATS.

| Job                 | Payload                   | Queued by                                                |
| ------------------- | ------------------------- | -------------------------------------------------------- |
| `project.duplicate` | `{ sourceId, projectId }` | `POST /api/projects/:id/duplicate`                       |
| `project.delete`    | `{ projectId }`           | `DELETE /api/projects/:id`                               |
| `app.delete`        | `{ appId, projectId }`    | The app delete route, and the project delete job per app |
| `app.purge`         | `{ projectId, appId? }`   | Either delete with `purge=true`, due an hour later       |
| `issue.suggest`     | `{ appId, issueId }`      | The suggestion route and the alert sweeper              |

What each job does is in [projects.md](projects.md), [apps.md](apps.md), and [AI fix suggestions](issue-ai-suggestion.md).

When upgrading from the old immediate-delete schema, stop older application
instances before starting the new version. Before applying the foreign-key
migrations, startup removes database rows whose parent was already deleted.
It preserves existing app-delete jobs and queues one if needed, so source-map
bodies are still removed by the worker after startup. If an app still exists
but its SDK row is missing, startup deletes the orphaned map bodies before
removing their rows. Startup retries this cleanup on the next launch if it
fails; the Postgres migration lock serializes new instances.

## Why Postgres

A job comes from a database write: a copy, a delete. With NATS the write and
the publish were two steps, so one could happen without the other: a failed
publish left a copy without apps, and a job could run before the write it
came from had committed. In Postgres the job is a row inserted by the
statement that makes the change, so both commit or neither does, and no
worker sees the job before its commit.

Alert notifications stay on NATS: they come from ingestion, not a database
write, and have their own retry schedule and dead letter queue. A notification
that cannot be parsed is retried like a failed delivery, not acked, so it
reaches the dead letter queue; the Notifications page (Deliveries tab) shows its
raw text and offers Dismiss only. A delivery for a deleted channel is acked and
dropped.

So does the events consumer (issues and their alerts). It retries a failing
message until it succeeds or reaches 100 deliveries, so an outage of a few
minutes loses nothing. A message with a line that can never parse is retried
the same way: the consumer applies the lines that parse and leaves the message
unacked. At 100 deliveries JetStream writes a max-deliveries advisory to the
`DLQ` stream (the one the notifications use), and the original stays in the
`CONSUMERS` stream, which keeps a year of messages. An admin lists these at
`/api/dead-events` and on the Notifications page (Events tab), and resends an event to its
subject or dismisses it (which deletes the original too). The bell in the header counts
them with the undelivered notifications, and links to the Events tab.

## How it works

- `JobQueue` (`backend/jobs/index.ts`) queues and runs the jobs; every job's
  function is in `backend/jobs/handlers.ts`, by name. The payload types are
  in `backend/protocol/jobs.ts`.
- A job is queued by the DAO statement that makes its change, as a CTE
  that inserts it from the rows the change returned (`projectDAO.delete`,
  `projectDAO.duplicate`, `appDAO.delete`, `appDAO.deleteNext`). The job
  commits with the change or not at all, and a change that touches no row
  (a repeat, an unknown id, another project's app) queues nothing, so no
  request can queue work for a row it did not change. A route stays one
  query.
- `run_after` is both when a job is due and its lease. A claim takes the
  next due job with `FOR UPDATE SKIP LOCKED`, moves `run_after` 60 s ahead
  and adds 1 to `attempts`, in one statement. While the job runs, the
  worker renews the lease every 20 s. Done, the row is deleted; failed, it
  is due again after 5 s, doubling up to 5 minutes, forever. A worker that
  dies stops renewing, so the job is due again once the lease lapses.
  Renewing, deleting and rescheduling match the claim's `attempts`, so a
  worker whose lease lapsed and was claimed again no longer touches the
  row.
- Failures save their last error on the job. Admins can inspect jobs on
  their third claim or later at `GET /api/jobs` and in Settings → Jobs;
  these jobs generally continue retrying until they succeed. The suggestion
  job records a failure after three attempts and completes.
- A job may so run more than once, or run again after a partial run: every
  job is written to be safe to repeat.
- A job that walks rows keeps its progress in its row's `cursor`, and each
  step moves the cursor in the statement that does the step, matching the
  job's id and claim (`attempts`). The step and the cursor commit
  together, so a rerun goes on from the last committed step, and a worker
  whose claim lapsed changes nothing. The handler receives the claim
  (`{ id, attempts, cursor }`) with the payload. `project.duplicate` (the
  last source app copied) and `project.delete` (the last app deleted) walk
  rows this way. `app.delete` needs no cursor: each step deletes rows, so
  a rerun finds only what is left. `app.purge` neither: its steps are
  ClickHouse mutations and object store deletes, which a Postgres cursor
  cannot commit with; both are idempotent, so a rerun repeats them.
- The workers wake on `LISTEN jobs`: a trigger on `jobs` notifies on every
  insert, at commit (a rolled back job wakes no one). An idle worker sleeps
  until the next `run_after`, at most a minute, which also covers a missed
  notification and a lapsed lease.
- `start(handlers)` runs `JOB_CONCURRENCY` workers (default 4) on the
  process, `stop()` stops claiming and waits for the jobs running. The
  consumer process (`backend/consumer-entry.ts`) runs them; any number of
  processes may, since each job goes to one worker. The test preload runs
  them for each file's database.
- `LISTEN` holds a connection of its own, so it needs a direct Postgres
  connection, not one through a transaction pooler. Without notifications
  the jobs still run, at most a minute late.
