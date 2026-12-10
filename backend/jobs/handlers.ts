import { appDAO } from "db/dao/apps";
import { projectDAO } from "db/dao/projects";
import { featureFlagDAO } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { sourceMapDAO } from "db/dao/source-maps";
import { retentionDAO } from "clickhouse";
import { appRoots } from "../auth";
import { forget } from "../cache";
import { purgeReplays } from "../domain/ingest";
import { deleteObjects } from "../object-store";
import type { JobHandlers } from ".";

// Every background job (see ./index.ts). Each may run more than once, so
// each is safe to repeat.
export const jobHandlers: JobHandlers = {
  // The route created the copy with this job. Copies the source's apps a
  // page at a time, each page with the cursor (projectDAO.copyApps), until
  // none is left or the copy is gone. A rerun goes on after the last page
  // copied. The copy is not a snapshot: it takes the source as each page
  // finds it.
  "project.duplicate": async ({ sourceId, projectId }, job) => {
    for (
      let cursor = await projectDAO.copyApps(sourceId, projectId, job);
      cursor;
      cursor = await projectDAO.copyApps(sourceId, projectId, job)
    )
      job.cursor = cursor;
  },

  // The route deleted the project with this job (and its purge, if asked).
  // First its flags, segments and channels, 200 per statement with what
  // cascades from them; each statement deletes what is left, so a rerun
  // needs no cursor. Then its apps one at a time, as much cascades from
  // each: each app's row goes in the statement that queues its own app
  // delete job and moves the cursor (appDAO.deleteNext), then its keys are
  // forgotten (the route retired the scopes, and the project's apps are out
  // of everyone's reach, so retiring them again per app would empty every
  // user's access cache once per app). A rerun goes on after the last app
  // deleted.
  "project.delete": async ({ projectId }, job) => {
    while ((await featureFlagDAO.deleteByProject(projectId)).length > 0);
    while ((await segmentDAO.deleteByProject(projectId)).length > 0);
    while ((await alertChannelDAO.deleteByProject(projectId)).length > 0);
    for (
      let next = await appDAO.deleteNext(projectId, job);
      next?.cursor;
      next = await appDAO.deleteNext(projectId, job)
    ) {
      job.cursor = next.cursor;
      if (next.publicKey)
        await forget(
          ...appRoots([
            {
              id: next.cursor,
              publicKey: next.publicKey,
              tokenHash: next.tokenHash,
            },
          ]),
        );
    }
    await projectDAO.deleteInactive(projectId, job);
  },

  // The app's row went with this job's insert, which selects from the
  // deleted row. Deletes its issues and source maps a page at a time, then
  // the bodies, after the rows: a symbolication that found a row finds its
  // body or nothing. Its upload chunks expire within a day.
  "app.delete": async ({ appId }) => {
    while ((await appDAO.deleteIssues(appId)).length > 0);
    while ((await sourceMapDAO.deleteByApp(appId)).length > 0);
    await deleteObjects(`sourcemaps/${appId}/`);
  },

  // A deleted app's or project's stored data, due an hour after its delete
  // (purgeDelayMs), queued only by a delete that removed the row. Both
  // deletes are idempotent.
  "app.purge": async ({ projectId, appId }) => {
    if (appId) {
      await retentionDAO.purgeApp(projectId, appId);
      await purgeReplays(projectId, appId);
    } else {
      await retentionDAO.purgeProject(projectId);
      await purgeReplays(projectId);
    }
  },
};
