import { appDAO } from "db/dao/apps";
import { projectDAO } from "db/dao/projects";
import { featureFlagDAO } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { sourceMapDAO } from "db/dao/source-maps";
import { issueDAO } from "db/dao/issues";
import { issueSuggestionDAO } from "db/dao/ai/suggestions";
import { eventsDAO, issueEventsDAO, retentionDAO } from "clickhouse";
import { aiConnectionDAO } from "db/dao/ai/connection";
import { complete } from "../ai";
import { suggestionPrompt } from "../domain/issue-suggestion";
import { appRoots } from "../auth";
import { forget } from "../cache";
import { purgeReplays } from "../domain/ingest";
import { deleteObjects } from "../object-store";
import type { JobHandlers } from ".";

export const jobHandlers: JobHandlers = {
  "project.duplicate": async ({ sourceId, projectId }, job) => {
    for (
      let cursor = await projectDAO.copyApps(sourceId, projectId, job);
      cursor;
      cursor = await projectDAO.copyApps(sourceId, projectId, job)
    )
      job.cursor = cursor;
  },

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

  "app.delete": async ({ appId, projectId }) => {
    while ((await appDAO.deleteIssues(appId)).length > 0);
    while ((await sourceMapDAO.deleteByApp(appId)).length > 0);
    await deleteObjects(`sourcemaps/${appId}/`);
    await appDAO.deleteInactive(appId);
    if (projectId) await projectDAO.deleteInactiveIfEmpty(projectId);
  },

  "app.purge": async ({ projectId, appId }) => {
    if (appId) {
      await retentionDAO.purgeApp(projectId, appId);
      await purgeReplays(projectId, appId);
    } else {
      await retentionDAO.purgeProject(projectId);
      await purgeReplays(projectId);
    }
  },
  "issue.suggest": async ({ appId, issueId }, job) => {
    const pending = await issueSuggestionDAO.find(issueId, appId, job.id);
    if (!pending || pending.text !== null) return;
    const connection = await aiConnectionDAO.findWithKey();
    if (job.attempts > 3 || !connection) {
      await issueSuggestionDAO.fail(issueId, job);
      return;
    }
    const issue = await issueDAO.findById(issueId, appId);
    const latest = issue && await issueEventsDAO.latestEnvelope(appId, issue.fingerprint);
    if (!latest?.messageId) {
      await issueSuggestionDAO.fail(issueId, job);
      return;
    }
    const event = await eventsDAO.findById(latest.messageId, latest.projectId, appId);
    if (!event) {
      await issueSuggestionDAO.fail(issueId, job);
      return;
    }
    const { system, user } = suggestionPrompt(event.envelopeItems, latest.culprit);
    const text = await complete(connection, system, user);
    await issueSuggestionDAO.fill(issueId, text, connection.model, job);
  },
};
