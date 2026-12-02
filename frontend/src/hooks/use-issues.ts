import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { issueFilterParams, parseIssueFilters } from "@/lib/issue-query";
import { useResource } from "./use-resource";
import type { BackendIssue, IssueOccurrenceRecord } from "@/lib/issue-view";
import type { LiveIssueDigest } from "@/lib/live-events";
import type { IssueStatus } from "@/lib/data";
import { mainPayload, type StoredEventRecord } from "@/lib/event-view";

const ISSUE_PAGE_SIZE = 20;

function sortIssues(rows: BackendIssue[], sort: string): BackendIssue[] {
  return [...rows].sort((a, b) => {
    const delta =
      sort === "frequent"
        ? b.eventCount - a.eventCount
        : sort === "users"
          ? (b.userCount ?? 0) - (a.userCount ?? 0)
          : sort === "first-seen"
            ? Date.parse(b.firstSeen) - Date.parse(a.firstSeen)
            : Date.parse(b.lastSeen) - Date.parse(a.lastSeen);
    return delta || a.id.localeCompare(b.id);
  });
}

export function useAppIssues(appId: string | undefined, query: string, sort: string) {
  const [issues, setIssues] = useState<BackendIssue[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const filters = useMemo(() => {
    try {
      return parseIssueFilters(query);
    } catch {
      return null;
    }
  }, [query]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    if (!appId) return;
    if (!filters) {
      setIssues([]);
      setHasMore(false);
      setNextCursor(null);
      setLoading(false);
      setError("Invalid issue query.");
      return;
    }
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);
    const params = issueFilterParams(filters);
    params.set("sort", sort);
    params.set("limit", String(ISSUE_PAGE_SIZE));
    void api
      .get<{
        data: BackendIssue[];
        meta: { sort: string; nextCursor?: string };
      }>(`/api/apps/${appId}/issues?${params.toString()}`, controller.signal)
      .then((page) => {
        if (!alive) return;
        setIssues(page.data);
        setNextCursor(page.meta.nextCursor ?? null);
        setHasMore(!!page.meta.nextCursor);
      })
      .catch((cause: unknown) => {
        if (!alive || controller.signal.aborted) return;
        setIssues([]);
        setHasMore(false);
        setNextCursor(null);
        setError(cause instanceof Error ? cause.message : "Failed to load issues.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [appId, filters, sort, reloadKey]);

  const loadMore = useCallback(async () => {
    if (!appId || !filters || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const params = issueFilterParams(filters);
      params.set("sort", sort);
      params.set("limit", String(ISSUE_PAGE_SIZE));
      params.set("cursor", nextCursor);
      const page = await api.get<{
        data: BackendIssue[];
        meta: { sort: string; nextCursor?: string };
      }>(`/api/apps/${appId}/issues?${params.toString()}`);
      setIssues((current) => [...current, ...page.data]);
      setNextCursor(page.meta.nextCursor ?? null);
      setHasMore(!!page.meta.nextCursor);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to load more issues.");
    } finally {
      setLoadingMore(false);
    }
  }, [appId, filters, sort, nextCursor, loadingMore]);

  const applyEventDigests = useCallback(
    (digests: LiveIssueDigest[], receivedAt: string) => {
      if (digests.length === 0) return;
      const occurrences = new Map<string, { digest: LiveIssueDigest; count: number }>();
      for (const digest of digests) {
        const entry = occurrences.get(digest.fingerprint);
        if (entry) entry.count += 1;
        else occurrences.set(digest.fingerprint, { digest, count: 1 });
      }
      setIssues((current) => {
        let changed = false;
        const next = current.map((issue) => {
          const entry = occurrences.get(issue.fingerprint);
          if (!entry) return issue;
          if (issue.latestEventId === entry.digest.eventId) return issue;
          changed = true;
          return {
            ...issue,
            title: entry.digest.title,
            culprit: entry.digest.culprit,
            level: entry.digest.level,
            type: entry.digest.type,
            lastRelease: entry.digest.release ?? issue.lastRelease,
            firstRelease: issue.firstRelease ?? entry.digest.release,
            tags: JSON.stringify(entry.digest.tags ?? {}),
            eventCount: issue.eventCount + entry.count,
            lastSeen: receivedAt,
            latestEventId: entry.digest.eventId,
          };
        });
        return changed ? sortIssues(next, sort) : current;
      });
    },
    [sort],
  );

  const applyLiveIssues = useCallback(
    (rows: BackendIssue[]) => {
      if (rows.length === 0) return;
      setIssues((current) => {
        const existingIds = new Set(current.map((issue) => issue.id));
        const byId = new Map(current.map((issue) => [issue.id, issue]));
        if (!filters) return current;
        const simple = Object.keys(filters).every(
          (key) => key === "statuses" || key === "excludedStatuses",
        );
        for (const row of rows) {
          if (!existingIds.has(row.id) && !simple) continue;
          byId.set(row.id, row);
        }
        const status =
          filters.statuses?.length === 1 ? filters.statuses[0] : undefined;
        let next = [...byId.values()];
        if (status) next = next.filter((issue) => issue.status === status);
        return sortIssues(next, sort);
      });
    },
    [filters, sort],
  );

  return {
    issues,
    loading,
    loadingMore,
    error,
    hasMore,
    reload,
    loadMore,
    applyEventDigests,
    applyLiveIssues,
  };
}

export function useIssueDetail(appId: string | undefined, issueId: string | undefined) {
  const resource = useResource<{
    issue: BackendIssue;
    occurrences: IssueOccurrenceRecord[];
    event: Record<string, unknown> | null;
  }>(
    async (signal) => {
      const id = issueId!;
      const record = await api.get<BackendIssue>(`/api/apps/${appId}/issues/${id}`, signal);
      const [events, event] = await Promise.all([
        api.get<{ data: IssueOccurrenceRecord[] }>(
          `/api/apps/${appId}/issues/${id}/events?limit=20`,
          signal,
        ),
        record.latestEventId
          ? api
              .get<StoredEventRecord>(
                `/api/apps/${record.appId}/events/${record.latestEventId}`,
                signal,
              )
              .then(({ envelopeItems }) => mainPayload(envelopeItems))
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      return { issue: record, occurrences: events.data, event };
    },
    [appId, issueId],
    {
      enabled: !!appId && !!issueId,
      fallbackError: "Failed to load the issue.",
    },
  );
  return {
    issue: resource.data?.issue ?? null,
    occurrences: resource.data?.occurrences ?? [],
    event: resource.data?.event ?? null,
    notFound: resource.notFound,
    error: resource.error,
    loading: resource.loading,
    reload: resource.reload,
  };
}

export type StatusCounts = Record<IssueStatus, number>;

export function useIssueCounts(appId: string | undefined) {
  const resource = useResource<StatusCounts>(
    (signal) =>
      api.get<StatusCounts>(`/api/apps/${appId}/issues/counts`, signal),
    [appId],
    { enabled: !!appId },
  );
  return {
    counts: resource.error ? null : resource.data,
    reload: resource.reload,
  };
}
