import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { abortable, call, client } from "@/lib/client";
import { parseIssueFilters, type IssueSort } from "@/lib/issue-query";
import { useResource } from "./use-resource";
import type { BackendIssue, IssueOccurrenceRecord } from "@/lib/issue-view";
import type { IssueStatus } from "@/lib/data";
import { mainPayload } from "@/lib/event-view";

const ISSUE_PAGE_SIZE = 20;

/** A list row; `liveAt` is the live batch that last added or changed it. */
export type IssueRow = BackendIssue & { liveAt?: string };

export interface LiveIssueDigest {
  eventId: string;
  fingerprint: string;
  title: string;
  culprit: string | null;
  level: string;
  type: "error" | "message";
  release: string | null;
  environment: string | null;
  user: string | null;
  tags: Record<string, string>;
}

export interface LiveTrackedIssue {
  id: string;
  fingerprint: string;
  title: string;
}

/** One ingest batch as the issue tracker saw it. */
export interface LiveIssueBatch {
  receivedAt: string;
  newIssues: LiveTrackedIssue[];
  regressions: LiveTrackedIssue[];
  digests: LiveIssueDigest[];
}

/** An issue the batch opened, as a list row built from the batch's digests. */
function newIssueRow(appId: string, issue: LiveTrackedIssue, batch: LiveIssueBatch): BackendIssue {
  const digests = batch.digests.filter(({ fingerprint }) => fingerprint === issue.fingerprint);
  const first = digests[0];
  return {
    id: issue.id,
    appId,
    fingerprint: issue.fingerprint,
    title: issue.title,
    culprit: first?.culprit ?? null,
    level: first?.level ?? "error",
    type: first?.type ?? "error",
    firstRelease: first?.release ?? null,
    lastRelease: digests.at(-1)?.release ?? null,
    status: "unresolved",
    resolvedAt: null,
    eventCount: digests.length,
    userCount: new Set(digests.flatMap(({ user }) => (user ? [user] : []))).size,
    tags: JSON.stringify(first?.tags ?? {}),
    firstSeen: batch.receivedAt,
    lastSeen: batch.receivedAt,
    latestEventId: first?.eventId ?? null,
  };
}

function sortIssues(rows: BackendIssue[], sort: IssueSort): BackendIssue[] {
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

export function useAppIssues(appId: string | undefined, query: string, sort: IssueSort) {
  const [issues, setIssues] = useState<IssueRow[]>([]);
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
      setLoading(false);
      setError("Invalid issue query.");
      return;
    }
    const controller = new AbortController();
    let alive = true;
    setLoading(true);
    setError(null);
    void call(
      client.api.apps({ appId }).issues.get({
        query: { ...filters, sort, limit: String(ISSUE_PAGE_SIZE) },
        ...abortable(controller.signal),
      }),
    )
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
      const page = await call(
        client.api.apps({ appId }).issues.get({
          query: { ...filters, sort, limit: String(ISSUE_PAGE_SIZE), cursor: nextCursor },
        }),
      );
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
            liveAt: receivedAt,
          };
        });
        return changed ? sortIssues(next, sort) : current;
      });
    },
    [sort],
  );

  // A live batch, built into rows here rather than fetched: its new issues
  // join the list (when it is filtered by status only), its regressions turn
  // unresolved, and its digests update the counts. A new row's latest event
  // is the batch's first, so the digests skip it, and a batch applied twice
  // (a reconnect repeats the last one) changes nothing.
  const applyLiveBatch = useCallback(
    (batch: LiveIssueBatch) => {
      const regressed = new Set(batch.regressions.map(({ id }) => id));
      setIssues((current) => {
        if (!filters) return current;
        const simple = Object.keys(filters).every(
          (key) => key === "statuses" || key === "excludedStatuses",
        );
        const known = new Set(current.map(({ id }) => id));
        const added = batch.newIssues
          .filter(({ id }) => simple && !known.has(id))
          .map((issue) => ({ ...newIssueRow(appId!, issue, batch), liveAt: batch.receivedAt }));
        const status = filters.statuses?.length === 1 ? filters.statuses[0] : undefined;
        const next = [
          ...current.map((issue) =>
            regressed.has(issue.id)
              ? { ...issue, status: "unresolved" as IssueStatus, liveAt: batch.receivedAt }
              : issue,
          ),
          ...added,
        ];
        return sortIssues(
          next.filter((issue) => !status || issue.status === status),
          sort,
        );
      });
      applyEventDigests(batch.digests, batch.receivedAt);
    },
    [appId, filters, sort, applyEventDigests],
  );

  return {
    issues,
    loading,
    loadingMore,
    error,
    hasMore,
    reload,
    loadMore,
    applyLiveBatch,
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
      const issues = client.api.apps({ appId: appId! }).issues({ id });
      const record = await call(issues.get(abortable(signal)));
      const [events, event] = await Promise.all([
        call(issues.events.get({ query: { limit: "20" }, ...abortable(signal) })),
        record.latestEventId
          ? call(
              client.api
                .apps({ appId: record.appId })
                .events({ eventId: encodeURIComponent(record.latestEventId) })
                .get(abortable(signal)),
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

export function useIssueHistogram(appId: string | undefined, issueId: string | undefined) {
  const resource = useResource(
    async (signal) => ({
      issueId,
      counts: (
        await call(
          client.api.apps({ appId: appId! }).issues({ id: issueId! }).histogram.get(abortable(signal)),
        )
      ).data.map(({ count }) => count),
    }),
    [appId, issueId],
    { enabled: !!appId && !!issueId },
  );
  return resource.data && resource.data.issueId === issueId ? resource.data.counts : null;
}

export function useTracker() {
  const resource = useResource((signal) => call(client.api.tracker.get(abortable(signal))), []);
  return {
    tracker: resource.notFound || resource.error ? null : resource.data,
    loading: resource.loading,
  };
}

export function useIssueTicket(
  appId: string | undefined,
  issueId: string | undefined,
  enabled: boolean,
) {
  const resource = useResource(
    async (signal) => ({
      issueId,
      ticket: await call(
        client.api.apps({ appId: appId! }).issues({ id: issueId! }).ticket.get(abortable(signal)),
      ),
    }),
    [appId, issueId, enabled],
    { enabled: !!appId && !!issueId && enabled },
  );
  const { reload, data } = resource;
  const ticket =
    !resource.notFound && !resource.error && data && data.issueId === issueId
      ? data.ticket
      : null;
  useEffect(() => {
    if (ticket) return;
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload, ticket]);
  const settledFor = useRef<string | undefined>(undefined);
  if (!resource.loading) settledFor.current = issueId;
  return {
    ticket,
    failed: !!resource.error,
    loading: resource.loading && settledFor.current !== issueId,
  };
}

export function useIssueTagBreakdown(
  appId: string | undefined,
  issueId: string | undefined,
  key: string | undefined,
) {
  const resource = useResource(
    async (signal) => ({
      issueId,
      key,
      rows: (
        await call(
          client.api
            .apps({ appId: appId! })
            .issues({ id: issueId! })
            .tags({ key: key! })
            .get({ query: { limit: "3" }, ...abortable(signal) }),
        )
      ).data,
    }),
    [appId, issueId, key],
    { enabled: !!appId && !!issueId && !!key },
  );
  const { data } = resource;
  return !resource.notFound && !resource.error && data && data.issueId === issueId && data.key === key
    ? data.rows
    : null;
}

export function useIssueCounts(appId: string | undefined) {
  const resource = useResource(
    (signal) => call(client.api.apps({ appId: appId! }).issues.counts.get(abortable(signal))),
    [appId],
    { enabled: !!appId },
  );
  return {
    counts: resource.error ? null : resource.data,
    reload: resource.reload,
  };
}
