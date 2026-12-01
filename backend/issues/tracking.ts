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
        { appId, fingerprint, firstRelease: list[0]!.release, receivedAt },
        tx,
      );
      if (!row) continue;
      const tracked = { fingerprint, title: list.at(-1)!.title };
      if (row.created) {
        newIssues.push({ id: row.id, ...tracked });
      } else {
        const regressed = await issueDAO.regress(appId, fingerprint, tx);
        if (regressed) regressions.push({ id: regressed.id, ...tracked });
      }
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
