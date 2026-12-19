import { issueEventsDAO } from "clickhouse";
import { MAX_LIMIT } from "clickhouse/cursor";
import { issueSuggestionDAO } from "db/dao/ai/suggestions";

export async function suggestBusyIssues({ appId, autoMinRate, remaining }: {
  appId: string;
  autoMinRate: number;
  remaining: number;
}, deadline?: AbortSignal): Promise<void> {
  let cursor: { count: number; fingerprint: string } | undefined;
  while (remaining > 0 && !deadline?.aborted) {
    const page = await issueEventsDAO.busy({ appId, minRate: autoMinRate, cursor, limit: MAX_LIMIT });
    if (deadline?.aborted || page.length === 0) return;
    remaining -= await issueSuggestionDAO.claimAuto(appId, autoMinRate, page.map(({ fingerprint }) => fingerprint));
    if (page.length < MAX_LIMIT) return;
    cursor = page.at(-1);
  }
}
