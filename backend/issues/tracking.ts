import { db } from "db";
import { issueDAO } from "db/dao/issues";
import { nats, TOPICS } from "../nats";
import { fireIssueTriggerRules } from "../alerting/evaluation";
import type { IssueDigest } from "../domain/issue-digest";
import type { TrackedIssue } from "../protocol/issues";

export async function applyIngestedEvent(
  appId: string,
  digests: IssueDigest[],
  receivedAt: string,
  projectId: string,
): Promise<void> {
  if (digests.length === 0) return;
  const scope = { appId, projectId, receivedAt };
  const issues = await db.transaction(async (tx) => {
    const groups = new Map<string, IssueDigest[]>();
    for (const digest of digests) {
      const list = groups.get(digest.fingerprint);
      if (list) list.push(digest);
      else groups.set(digest.fingerprint, [digest]);
    }

    const newIssues: TrackedIssue[] = [];
    const regressions: TrackedIssue[] = [];
    for (const [fingerprint, list] of groups) {
      const row = await issueDAO.insert(
        {
          appId,
          fingerprint,
          // An envelope's events share a release; skip one that carries none.
          release: list.find((digest) => digest.release)?.release ?? null,
          receivedAt,
        },
        tx,
      );
      const tracked = { id: row.id, fingerprint, title: list.at(-1)!.title };
      if (row.created) newIssues.push(tracked);
      else if (row.regressed) regressions.push(tracked);
    }

    if (newIssues.length > 0)
      await fireIssueTriggerRules(tx, scope, "new_issue", newIssues);
    if (regressions.length > 0)
      await fireIssueTriggerRules(tx, scope, "regression", regressions);
    return [...newIssues, ...regressions];
  });

  if (issues.length > 0) {
    void nats.publish(
      `${TOPICS.ISSUES}.${projectId}.${appId}`,
      JSON.stringify({ issues, receivedAt }),
    );
  }
}
