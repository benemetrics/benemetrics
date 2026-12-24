import { db } from "db";
import { issueDAO } from "db/dao/issues";
import { natsStream, TOPICS } from "../nats";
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
  const { newIssues, regressions } = await db.transaction(async (tx) => {
    const groups = new Map<string, IssueDigest[]>();
    for (const digest of digests) {
      const list = groups.get(digest.fingerprint);
      if (list) list.push(digest);
      else groups.set(digest.fingerprint, [digest]);
    }

    const rows = await issueDAO.insert(
      appId,
      [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([fingerprint, list]) => ({
        fingerprint,
        // An envelope's events share a release; skip one that carries none.
        release: list.find((digest) => digest.release)?.release ?? null,
        receivedAt,
      })),
      tx,
    );
    const tracked = (row: (typeof rows)[number]) => ({
      id: row.id,
      fingerprint: row.fingerprint,
      title: groups.get(row.fingerprint)!.at(-1)!.title,
    });
    const newIssues: TrackedIssue[] = rows.filter((row) => row.created).map(tracked);
    const regressions: TrackedIssue[] = rows.filter((row) => !row.created && row.regressed).map(tracked);

    if (newIssues.length > 0)
      await fireIssueTriggerRules(tx, scope, "new_issue", newIssues);
    if (regressions.length > 0)
      await fireIssueTriggerRules(tx, scope, "regression", regressions);
    return { newIssues, regressions };
  });

  // The live issue streams forward this line as is (one JSON line each):
  // the issues the batch opened or reopened, and its digests, from which the
  // page updates counts and last seen without asking for the issues again.
  // Live updates are best effort, so a failed publish is dropped.
  void natsStream
    .publish(
      `${TOPICS.LIVE}.issues.${appId}`,
      `${JSON.stringify({ receivedAt, newIssues, regressions, digests })}\n`,
    )
    .catch(() => {});
}
