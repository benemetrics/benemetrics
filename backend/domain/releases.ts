import type { ReleaseData } from "clickhouse/dao/releases";

export function summarizeReleases(
  releases: ReleaseData[],
  issueStates: Array<{
    fingerprint: string;
    status: string;
    regressedReleases: string[];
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
      if (state.regressedReleases.includes(release.version))
        regressedIssueCount += 1;
      else if (issue.isNew) newIssueCount += 1;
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
