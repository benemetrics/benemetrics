import { useOutletContext, useSearchParams } from "react-router-dom";
import { useState } from "react";
import { Search, User, X } from "lucide-react";
import { toast } from "sonner";
import { compact, type IssueStatus } from "@/lib/data";
import { timeAgoReal } from "@/lib/time";
import { Btn, LevelBadge, Pill } from "@/components/ui-kit";
import { issueFilterSuggestions } from "@/lib/issue-filter";
import { IssueDetail } from "@/components/issue-detail";
import { cn } from "@/lib/utils";
type IssueSort = "last seen" | "most frequent" | "first seen" | "users";
import { useParams } from "@/components/app-link";
import { api } from "@/lib/api";
import {
  occurrencesToEvents,
  framesFromEventPayload,
  toIssueView,
  type BackendIssue,
} from "@/lib/issue-view";
import { useAppLiveFeed } from "@/hooks/use-live-feed";
import type { AppOutlet } from "@/hooks/use-apps";
import { useAppIssues, useIssueCounts, useIssueDetail } from "@/hooks/use-issues";

const SORT_MAP: Record<IssueSort, "new" | "frequent" | "first-seen" | "users"> = {
  "last seen": "new",
  "most frequent": "frequent",
  "first seen": "first-seen",
  users: "users",
};

const STATUSES: IssueStatus[] = ["unresolved", "resolved", "ignored"];

export default function IssuesPage() {
  const params = useParams();
  const { app, canWrite } = useOutletContext<AppOutlet>();
  const [searchParams] = useSearchParams();
  const initialQ = searchParams.get("q") ?? "";
  const rawStatus = searchParams.get("status");
  const initialStatus: IssueStatus | "all" =
    rawStatus === "all" ||
    rawStatus === "unresolved" ||
    rawStatus === "resolved" ||
    rawStatus === "ignored"
      ? rawStatus
      : "unresolved";

  const [filter, setFilter] = useState<IssueStatus | "all">(initialStatus);
  const [sort, setSort] = useState<IssueSort>("last seen");
  const [q, setQ] = useState(initialQ ?? "");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [statusOverrides, setStatusOverrides] = useState<Record<string, IssueStatus>>({});

  const hasStatusTerm = /(?:^|\s)is:\S+/.test(q);
  const statusTerm = filter === "all" || hasStatusTerm ? "" : `is:${filter}`;
  const query = [q.trim(), statusTerm].filter(Boolean).join(" ");

  const {
    issues,
    loading,
    loadingMore,
    error,
    hasMore,
    reload,
    loadMore,
    applyEventDigests,
    applyLiveIssues,
  } = useAppIssues(params.appId, query, SORT_MAP[sort]);
  const { counts, reload: reloadCounts } = useIssueCounts(params.appId);
  const detail = useIssueDetail(params.appId, selectedId ?? undefined);
  const live = useAppLiveFeed({
    projectId: params.projectId,
    appId: params.appId,
    onEvent: (item) => applyEventDigests(item.issueEvents, item.receivedAt),
    onIssues: (update) => {
      void (async () => {
        const unique = [...new Map(update.issues.map((tracked) => [tracked.id, tracked])).values()];
        const rows = await Promise.all(
          unique.map((tracked) =>
            api
              .get<BackendIssue>(`/api/apps/${params.appId}/issues/${tracked.id}`)
              .catch(() => null),
          ),
        );
        applyLiveIssues(rows.filter((row): row is BackendIssue => row !== null));
        setStatusOverrides((current) => {
          const next = { ...current };
          for (const row of rows) {
            if (row) delete next[row.id];
          }
          return next;
        });
        reloadCounts();
      })();
    },
  });

  const views = issues.map((record) => toIssueView(record, statusOverrides[record.id]));
  const selected = views.find((issue) => issue.id === selectedId) ?? null;
  const selectedDetail = selected && detail.issue?.id === selected.id ? detail : null;
  const selectedView =
    selected && selectedDetail
      ? {
          ...selected,
          frames: framesFromEventPayload(selectedDetail.event) ?? selected.frames,
        }
      : selected;
  const suggestions = issueFilterSuggestions(q, views).slice(0, 12);
  const selectedEvents =
    selectedView && selectedDetail
      ? occurrencesToEvents(selectedView.id, selectedDetail.occurrences)
      : [];
  const updateStatus = async (id: string, status: IssueStatus) => {
    const previous =
      statusOverrides[id] ?? issues.find((issue) => issue.id === id)?.status ?? "unresolved";
    setStatusOverrides((current) => ({ ...current, [id]: status }));
    try {
      await api.patch(`/api/apps/${params.appId}/issues/${id}`, { status });
      reload();
      reloadCounts();
    } catch (cause) {
      setStatusOverrides((current) => ({ ...current, [id]: previous }));
      toast.error(cause instanceof Error ? cause.message : "Could not update the issue");
    }
  };

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <title>{`${app.name} · Issues — benemetrics`}</title>
      <div className="min-w-0 space-y-3">
        <div className="flex min-w-0 flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
          {filter === "all" ? (
            <div className="flex min-w-0 items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-md border bg-card px-2 py-1 font-mono text-xs">
                all statuses
                <button
                  aria-label="Show unresolved issues only"
                  title="Show unresolved issues only"
                  onClick={() => setFilter("unresolved")}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            </div>
          ) : (
            <div className="grid min-w-0 grid-cols-3 gap-1 rounded-md bg-muted p-1">
              {STATUSES.map((s) => (
                <Btn
                  key={s}
                  onClick={() => {
                    setFilter(s);
                    setQ((value) => value.replace(/(?:^|\s)is:\S+/g, "").trim());
                  }}
                  className={cn(
                    "justify-center border-0 px-1.5 py-1 text-xs capitalize sm:px-3",
                    filter === s ? "bg-card text-foreground shadow-sm" : "text-muted-foreground",
                  )}
                >
                  {s} <span className="font-mono opacity-60">{counts?.[s] ?? "—"}</span>
                </Btn>
              ))}
            </div>
          )}
          {live && <Pill tone="primary">live</Pill>}
          <div className="relative min-w-0 xl:w-96">
            <label className="flex min-w-0 items-center gap-2 rounded-md border bg-card px-2 py-1.5">
              <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <input
                aria-label="Search issues"
                role="combobox"
                aria-expanded={open && suggestions.length > 0}
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setOpen(true);
                  setActive(0);
                }}
                onFocus={() => setOpen(true)}
                onBlur={() => setTimeout(() => setOpen(false), 120)}
                onKeyDown={(e) => {
                  if (!open || !suggestions.length) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setActive((i) => (i + 1) % suggestions.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setActive((i) => (i - 1 + suggestions.length) % suggestions.length);
                  } else if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    const suggestion = suggestions[active];
                    if (suggestion) setQ(suggestion.insert);
                    setActive(0);
                  } else if (e.key === "Escape") setOpen(false);
                }}
                placeholder="Try os:, release:, flag:…"
                className="min-w-0 w-full bg-transparent font-mono text-xs outline-none placeholder:text-muted-foreground"
              />
              {q && (
                <button
                  aria-label="Clear search"
                  onClick={() => setQ("")}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </label>
            {open && suggestions.length > 0 && (
              <ul
                role="listbox"
                className="absolute left-0 right-0 z-20 mt-1 max-h-72 overflow-y-auto rounded-md border bg-card p-1 shadow-lg"
              >
                {suggestions.map((s, i) => (
                  <li key={s.label} role="option" aria-selected={i === active}>
                    <button
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setQ(s.insert);
                        setActive(0);
                      }}
                      onMouseEnter={() => setActive(i)}
                      className={cn(
                        "flex w-full min-w-0 items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-left font-mono text-xs",
                        i === active && "bg-accent",
                      )}
                    >
                      <span className="min-w-0 truncate text-primary">{s.label}</span>
                      {s.hint && (
                        <span className="shrink-0 truncate font-sans text-[11px] text-muted-foreground">
                          {s.hint}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between text-xs">
          <label>
            Sort{" "}
            <select
              aria-label="Sort issues"
              value={sort}
              onChange={(e) => setSort(e.target.value as IssueSort)}
              className="ml-2 rounded-md border bg-card px-2 py-1"
            >
              {["last seen", "most frequent", "first seen", "users"].map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          </label>
          <span className="text-muted-foreground">
            {issues.length}
            {hasMore ? "+" : ""} issues
          </span>
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="panel divide-y">
          {loading && (
            <div className="p-8 text-center font-mono text-sm text-muted-foreground">
              Loading issues…
            </div>
          )}
          {!loading && views.length === 0 && (
            <div className="p-8 text-center font-mono text-sm text-muted-foreground">
              No {filter === "all" ? "matching" : filter} issues.
            </div>
          )}
          {views.map((i) => (
            <button
              key={i.id}
              onClick={() => setSelectedId(i.id)}
              className={cn(
                "grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-3 text-left hover:bg-muted/60 sm:flex",
                selectedId === i.id && "bg-accent",
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <LevelBadge level={i.level} />
                  <span className="truncate font-semibold">{i.type}</span>
                </div>
                <div className="mt-0.5 truncate text-sm text-muted-foreground">{i.message}</div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 font-mono text-[11px] text-muted-foreground">
                  <span className="text-primary">{i.shortId}</span>
                  <span>{timeAgoReal(i.lastSeen)}</span>
                  {i.assignee && (
                    <span className="flex items-center gap-1">
                      <User className="h-3 w-3" />
                      {i.assignee}
                    </span>
                  )}
                </div>
              </div>
              <div className="w-12 shrink-0 text-right">
                <div className="font-mono text-sm">{compact(i.events)}</div>
                <div className="text-[10px] text-muted-foreground">events</div>
              </div>
            </button>
          ))}
        </div>
        <div className="flex justify-center py-2">
          {hasMore ? (
            <Btn onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Load more issues"}
            </Btn>
          ) : (
            !loading && (
              <p role="status" className="text-xs text-muted-foreground">
                End of results
              </p>
            )
          )}
        </div>
      </div>

      <div className="hidden lg:block">
        <div className="panel sticky top-16 max-h-[calc(100vh-5rem)] overflow-y-auto p-5">
          {selected ? (
            <IssueDetail
              events={selectedEvents}
              issue={selectedView ?? selected}
              status={selected.status}
              onStatus={(status) => void updateStatus(selected.id, status)}
              canWrite={canWrite}
            />
          ) : (
            <div className="py-20 text-center font-mono text-sm text-muted-foreground">
              ← Pick an issue to see its stack trace
            </div>
          )}
        </div>
      </div>
      {selected && (
        <div
          className="fixed inset-0 z-30 flex flex-col bg-foreground/20 lg:hidden"
          onClick={() => setSelectedId(null)}
        >
          <div
            className="mt-auto min-w-0 max-h-[88vh] overflow-x-hidden overflow-y-auto rounded-t-lg border-t bg-card p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <IssueDetail
              events={selectedEvents}
              issue={selectedView ?? selected}
              status={selected.status}
              onStatus={(status) => void updateStatus(selected.id, status)}
              canWrite={canWrite}
              onClose={() => setSelectedId(null)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
