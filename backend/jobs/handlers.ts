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
import { appAiSettingsDAO } from "db/dao/ai/settings";
import { AiError, complete } from "../ai";
import { eventOf, suggestionPrompt } from "../domain/issue-suggestion";
import { suggestionContext } from "../domain/issue-suggestion-context";
import { suggestionStream } from "../domain/suggestion-stream";
import { loadSources, symbolicateFrames } from "../source-maps";
import { observability } from "../observability";
import { appRoots } from "../auth";
import { forget } from "../cache";
import { purgeReplays } from "../domain/replays";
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
  "issue.suggest": async ({ appId, issueId, requestedBy }, job) => {
    const pending = await issueSuggestionDAO.find(issueId, appId, job.id);
    if (!pending || pending.failed || pending.text !== null) return;
    const connection = await aiConnectionDAO.findWithKey();
    if (job.attempts > 3) {
      await issueSuggestionDAO.fail(issueId, job);
      return;
    }
    if (!connection) {
      await issueSuggestionDAO.fail(issueId, job, "AI is not configured");
      return;
    }
    try {
      const issue = await issueDAO.findById(issueId, appId);
      const latest = issue && await issueEventsDAO.latestEnvelope(appId, issue.fingerprint);
      const event =
        latest?.messageId && await eventsDAO.findById(latest.messageId, latest.projectId, appId);
      if (!latest || !event) {
        await issueSuggestionDAO.fail(issueId, job, "The issue or its latest event is gone");
        return;
      }
      const parsed = eventOf(event.envelopeItems);
      const { payload, newestFirst } = parsed;
      if (payload)
        await symbolicateFrames(appId, payload, true).catch((e) => {
          console.error("[source-maps] symbolication failed:", e);
          observability.report(e);
        });
      const checksums = newestFirst.flatMap((frame) => frame.sources_checksum ?? []);
      const context =
        checksums.length > 0 && (await appAiSettingsDAO.find(appId)).sendSource
          ? await suggestionContext(newestFirst, await loadSources(appId, checksums))
          : undefined;
      const withCode = context && context.refs.length > 0 ? context : undefined;
      const { system, user } = suggestionPrompt(parsed, latest.culprit, withCode);
      const stream = suggestionStream(appId, issueId, job);
      const text = await complete(connection, system, user, stream.push, {
        id: job.id,
        appId,
        issueId,
        attempt: job.attempts,
        source: (await appDAO.findById(appId))?.name ?? appId,
        userId: requestedBy ?? "sweeper",
      }).finally(stream.flush);
      const release = typeof payload?.release === "string" ? payload.release : "";
      await issueSuggestionDAO.fill(
        issueId,
        text,
        connection.model,
        withCode?.refs ?? null,
        /^[0-9a-f]{7,40}$/i.test(release) ? release : null,
        job,
      );
    } catch (error) {
      await issueSuggestionDAO
        .noteError(issueId, error instanceof AiError ? error.message : "Unexpected error", job)
        .catch(() => undefined);
      throw error;
    }
  },
};
