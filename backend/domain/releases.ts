import type { ReleaseData } from "clickhouse/dao/releases";

export function summarizeReleases(
  releases: ReleaseData[],
  issueStates: Array<{
    fingerprint: string;
    firstRelease: string | null;
    status: string;
    resolvedAt: string | null;
  }>,
) {
  const stateByFingerprint = new Map(
    issueStates.map((state) => [state.fingerprint, state]),
  );
  return releases.map(({ issues, ...release }) => {
    let issueCount = 0;
    let newIssueCount = 0;
    let regressedIssueCount = 0;
    let unresolvedIssueCount = 0;
    let fatalCount = 0;
    for (const issue of issues) {
      const state = stateByFingerprint.get(issue.fingerprint);
      if (!state) continue;
      issueCount += 1;
      if (state.firstRelease === release.version) newIssueCount += 1;
      else if (state.resolvedAt !== null && issue.firstSeen > state.resolvedAt)
        regressedIssueCount += 1;
      if (state.status === "unresolved") unresolvedIssueCount += 1;
      if (issue.fatal) fatalCount += 1;
    }
    return {
      ...release,
      issueCount,
      newIssueCount,
      regressedIssueCount,
      unresolvedIssueCount,
      fatalCount,
    };
  });
}
