import { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  Trophy,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { compact, type CreateFlagInput, type FlagStatus, type Segment } from "@/lib/data";
import { Btn, Crumbs, Pill } from "@/components/ui-kit";
import { EditStep, FlagForm } from "@/components/create-forms";
import { FlagGroups } from "@/components/flag-groups";
import { FlagLlmArms } from "@/components/flag-llm-arms";
import { Segments } from "@/components/segments";
import { ConfirmAction } from "@/components/confirm-action";
import { useParams } from "@/components/app-link";
import { NotFoundPage } from "@/components/not-found";
import { abortable, call, client } from "@/lib/client";
import { useProjectFlags, useFlagResults, useFlagWinners } from "@/hooks/use-flags";
import { useResource } from "@/hooks/use-resource";
import { useCursorList } from "@/hooks/use-cursor-list";
import {
  encodeDefaultValue,
  remainder,
  splitSentence,
  toFlagView,
  toBackendVariants,
  toSegmentView,
  type BackendFlag,
  type FlagView,
} from "@/lib/flag-view";
import { SplitBar, armColors } from "@/components/traffic-split";

const statusTone: Record<FlagStatus, "primary" | "warning" | "muted"> = {
  active: "primary",
  paused: "warning",
  draft: "muted",
  archived: "muted",
};

export default function FlagsPage() {
  const { projectId } = useParams();
  const header = useProjectFlags(projectId);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FlagStatus | "all">("all");
  // Search and status filter on the server, so only a page of flags loads.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);
  const flags = useCursorList(
    (page, signal) =>
      call(
        client.api.projects({ projectId })["feature-flags"].get({
          query: { ...page, ...(filter !== "all" && { status: filter }), ...(search && { search }) },
          ...abortable(signal),
        }),
      ),
    [projectId, filter, search],
    (flag) => flag.id,
    50,
  );
  const segments = useCursorList(
    (page, signal) =>
      call(
        client.api.projects({ projectId })["feature-flags"].segments.get({
          query: page,
          ...abortable(signal),
        }),
      ),
    [projectId],
    (segment) => segment.id,
    100,
  );
  const { reload: reloadHeader } = header;
  const { reload: reloadFlags } = flags;
  const { reload: reloadSegments } = segments;
  const reload = useCallback(() => {
    reloadHeader();
    reloadFlags();
    reloadSegments();
  }, [reloadHeader, reloadFlags, reloadSegments]);
  const [form, setForm] = useState<FlagView | "new" | null>(null);
  const [remove, setRemove] = useState<FlagView | null>(null);
  const [promote, setPromote] = useState<{ flag: FlagView; key: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [savingGroups, setSavingGroups] = useState(false);

  const selectedFlag = flags.rows.find((flag) => flag.id === selected) ?? flags.rows[0];
  const winners = useFlagWinners(projectId, flags.rows);
  const attached = useResource(
    async (signal) => ({
      flagId: selectedFlag!.id,
      groups: await call(
        client.api
          .projects({ projectId })
          ["feature-flags"]({ id: selectedFlag!.id })
          .segments.get(abortable(signal)),
      ),
    }),
    [projectId, selectedFlag?.id, selectedFlag?.updatedAt],
    { enabled: !!selectedFlag },
  );

  const { data } = header;
  const error = header.error ?? flags.error ?? segments.error ?? attached.error;
  if (header.notFound) return <NotFoundPage />;
  if (error) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{error}</p>
        <Btn
          onClick={() => {
            reload();
            attached.reload();
          }}
        >
          Retry
        </Btn>
      </div>
    );
  }
  if (!data) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading feature flags…</div>;
  }

  const { project, counts } = data;
  const list = flags.rows.map((flag) => toFlagView(flag));
  const attachedGroups =
    attached.data && attached.data.flagId === selectedFlag?.id ? attached.data.groups : [];
  const segmentViews = [
    ...segments.rows,
    ...attachedGroups.filter((group) => !segments.rows.some((row) => row.id === group.id)),
  ].map(toSegmentView);
  const f = list.find((x) => x.flagId === selected) ?? list[0] ?? null;
  const raw = flags.rows.find((flag) => flag.id === f?.flagId);
  const count = (s: FlagStatus) => counts.find((row) => row.status === s)?.count ?? 0;

  const updateFlag = (updated: BackendFlag) => {
    const previous = flags.rows.find((row) => row.id === updated.id);
    const matches =
      (filter === "all" || updated.status === filter) &&
      (!search ||
        `${updated.key}\n${updated.description ?? ""}`
          .toLowerCase()
          .includes(search.toLowerCase()));
    flags.setRows((rows) =>
      rows.flatMap((row) => (row.id === updated.id ? (matches ? [updated] : []) : [row])),
    );
    if (!previous) return;
    if (previous.status !== updated.status) {
      header.mutate((current) => ({
        ...current,
        counts: ["draft", "active", "paused", "archived"].map((status) => ({
          status: status as typeof updated.status,
          count:
            (current.counts.find((row) => row.status === status)?.count ?? 0) +
            (status === updated.status ? 1 : 0) -
            (status === previous.status ? 1 : 0),
        })),
      }));
    }
    segments.setRows((rows) =>
      rows.map((row) => {
        const difference =
          Number(updated.segments.includes(row.id)) - Number(previous.segments.includes(row.id));
        return difference ? { ...row, flagCount: (row.flagCount ?? 0) + difference } : row;
      }),
    );
  };

  const run = async (action: Promise<unknown>, done: string, failed: string) => {
    try {
      await action;
      toast.success(done);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : failed);
    }
  };

  const saveGroups = async (flag: FlagView, ids: string[]) => {
    setSavingGroups(true);
    try {
      const updated = await call(
        client.api
          .projects({ projectId: project.id })
          ["feature-flags"]({ id: flag.flagId })
          .patch({ type: flag.type, segments: ids }),
      );
      updateFlag(updated);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save groups");
    } finally {
      setSavingGroups(false);
    }
  };

  const giveAll = (flag: FlagView, index: number) =>
    run(
      call(
        client.api
          .projects({ projectId: project.id })
          ["feature-flags"]({ id: flag.flagId })
          .patch({
            type: flag.type,
            variants: toBackendVariants(
              flag.variants.map((v, j) => ({ ...v, weight: j === index ? 100 : 0 })),
            ),
          }),
      ).then(updateFlag),
      `Everyone in the attached groups now gets ${flag.variants[index]?.key}`,
      "Could not update split",
    );

  const saveFlag = async (input: CreateFlagInput, existing?: FlagView) => {
    const variants = toBackendVariants(input.variants);
    const value = encodeDefaultValue(input.type, input.defaultValue);
    if (existing) {
      const updated = await call(
        client.api
          .projects({ projectId: project.id })
          ["feature-flags"]({ id: existing.flagId })
          .patch({
            type: existing.type,
            description: input.description,
            value,
            variants,
            segments: input.groups ?? existing.groups,
            primaryMetric: input.primaryMetric,
          }),
      );
      updateFlag(updated);
      toast.success("Flag saved");
    } else {
      const created = await call(
        client.api.projects({ projectId: project.id })["feature-flags"].post({
          key: input.key,
          description: input.description,
          type: input.type,
          value,
          variants,
          segments: input.groups ?? [],
          primaryMetric: input.primaryMetric,
        }),
      );
      setSelected(created.id);
      toast.success("Flag created");
      reload();
    }
  };

  return (
    <div className="min-w-0 space-y-4">
      <title>{`${project.name} · Flags — benemetrics`}</title>
      <Crumbs
        items={[
          { label: "projects", to: "/" },
          {
            label: project.name,
            to: "/projects/$projectId",
            params: { projectId },
            state: project,
          },
          { label: "flags" },
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold">Feature flags</h1>
          </div>
          <p className="text-sm text-muted-foreground">
            {count("active")} live · {count("paused")} paused · {count("draft")} drafts
          </p>
        </div>
        <Btn variant="primary" onClick={() => setForm("new")}>
          <Plus className="h-4 w-4" />
          New flag
        </Btn>
      </div>

      <section className="panel space-y-2 p-3" aria-label="User groups">
        <div className="flex flex-wrap items-center gap-2">
          <Users className="h-4 w-4 text-primary" />
          <span className="text-sm font-medium">User groups</span>
          {segments.rows.map(toSegmentView).map((s) => (
            <Pill key={s.id}>
              {s.name} · {s.flagCount} flags
            </Pill>
          ))}
          {segments.hasMore && (
            <Btn disabled={segments.loadingMore} onClick={() => void segments.loadMore()}>
              {segments.loadingMore ? "Loading…" : "Load more groups"}
            </Btn>
          )}
          <Btn
            className="ml-auto"
            onClick={() => setGroupsOpen((o) => !o)}
            aria-expanded={groupsOpen}
          >
            {groupsOpen ? "Done" : "Manage groups"}
            <ChevronDown
              className={cn("h-4 w-4 transition-transform", groupsOpen && "rotate-180")}
            />
          </Btn>
        </div>
        {groupsOpen && (
          <Segments
            projectId={project.id}
            segments={segments.rows.map(toSegmentView)}
            onChange={reload}
            onSaved={(updated) => {
              segments.setRows((rows) =>
                rows.map((row) =>
                  // A saved segment comes back without its flag count: keep it.
                  row.id === updated.id ? { ...row, ...updated } : row,
                ),
              );
              attached.mutate((current) => ({
                ...current,
                groups: current.groups.map((group) => (group.id === updated.id ? updated : group)),
              }));
            }}
          />
        )}
      </section>

      <div className="grid min-w-0 gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
        <aside
          className="panel min-w-0 space-y-2 p-2 lg:sticky lg:top-16 lg:self-start"
          aria-label="Flag list"
        >
          <div className="relative">
            <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
            <input
              aria-label="Search flags"
              placeholder="Search flags"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="w-full rounded-md border bg-card py-2 pl-8 pr-2 text-sm outline-none focus:border-primary"
            />
          </div>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by status">
            {(["all", "active", "paused", "draft", "archived"] as const).map((s) => (
              <button
                key={s}
                onClick={() => setFilter(s)}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-xs capitalize",
                  filter === s
                    ? "border-primary bg-primary/10 text-primary"
                    : "text-muted-foreground",
                )}
              >
                {s}
              </button>
            ))}
          </div>
          <ul className="max-h-[60vh] space-y-1 overflow-y-auto">
            {list.length === 0 && (
              <li className="py-6 text-center text-xs text-muted-foreground">
                {flags.loading ? "Loading flags…" : "No flags match."}
              </li>
            )}
            {list.map((x) => (
              <li key={x.flagId}>
                <button
                  onClick={() => setSelected(x.flagId)}
                  aria-current={f?.flagId === x.flagId}
                  className={cn(
                    "w-full space-y-1.5 rounded-md border px-2 py-2 text-left",
                    f?.flagId === x.flagId
                      ? "border-primary bg-primary/5"
                      : "border-transparent hover:bg-muted",
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "h-2 w-2 shrink-0 rounded-full",
                        x.status === "active"
                          ? "bg-primary"
                          : x.status === "paused"
                            ? "bg-warning"
                            : "bg-muted-foreground/40",
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-sm">{x.key}</span>
                    {winners[x.flagId] && (
                      <Trophy
                        aria-label={`Winner: ${winners[x.flagId]}`}
                        className="h-3.5 w-3.5 text-primary"
                      />
                    )}
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {x.type} · {x.groups.length ? `${x.groups.length} groups` : "no audience"} ·{" "}
                    {remainder(x.variants.map((v) => v.weight))}% default
                  </div>
                </button>
              </li>
            ))}
          </ul>
          {flags.hasMore && (
            <Btn
              className="w-full justify-center"
              disabled={flags.loadingMore}
              onClick={() => void flags.loadMore()}
            >
              {flags.loadingMore ? "Loading…" : "Load more flags"}
            </Btn>
          )}
        </aside>

        {selectedFlag &&
        form !== "new" &&
        (!attached.data || attached.data.flagId !== selectedFlag.id) ? (
          <p className="panel py-12 text-center text-muted-foreground">Loading groups…</p>
        ) : form ? (
          <FlagForm
            key={form === "new" ? "new" : form.flagId}
            segments={segmentViews}
            {...(form === "new" ? {} : { flag: form })}
            onCancel={() => setForm(null)}
            submit={saveFlag}
            onDone={() => setForm(null)}
          />
        ) : !f || !raw ? (
          <p className="panel py-12 text-center text-muted-foreground">
            {flags.loading
              ? "Loading flags…"
              : search || filter !== "all"
                ? "No flags match."
                : "No flags yet. Create one to start."}
          </p>
        ) : (
          <FlagDetail
            key={f.flagId}
            projectId={project.id}
            flag={raw}
            groups={f.groups}
            savingGroups={savingGroups}
            segments={segmentViews}
            onEdit={() => setForm(f)}
            onDelete={() => setRemove(f)}
            onPromote={(key) => setPromote({ flag: f, key })}
            onGroups={(ids) => void saveGroups(f, ids)}
            onStatus={(s) =>
              void run(
                call(
                  client.api
                    .projects({ projectId: project.id })
                    ["feature-flags"]({ id: f.flagId })
                    .status.post({ status: s }),
                ).then(updateFlag),
                `${f.key} is now ${s}`,
                "Could not update the status",
              )
            }
            onGiveAll={(i) => void giveAll(f, i)}
          />
        )}
      </div>
      <ConfirmAction
        open={!!remove}
        onClose={() => setRemove(null)}
        title={`Delete ${remove?.key}?`}
        description="Only drafts can be deleted."
        label="Delete flag"
        danger
        onConfirm={() =>
          remove &&
          run(
            call(
              client.api
                .projects({ projectId: project.id })
                ["feature-flags"]({ id: remove.flagId })
                .delete(),
            ).then(() => {
              setRemove(null);
              setSelected(null);
              reload();
            }),
            "Flag deleted",
            "Could not delete flag",
          )
        }
      />
      <ConfirmAction
        open={!!promote}
        onClose={() => setPromote(null)}
        title={`Promote ${promote?.key}?`}
        description="The winning value becomes the default and every user gets it (variants drop to 0%)."
        label="Promote"
        onConfirm={() =>
          promote &&
          run(
            call(
              client.api
                .projects({ projectId: project.id })
                ["feature-flags"]({ id: promote.flag.flagId })
                .promote.post({ key: promote.key }),
            ).then((updated) => {
              updateFlag(updated);
              setPromote(null);
            }),
            "Winner promoted",
            "Could not promote winner",
          )
        }
      />
    </div>
  );
}

function FlagDetail({
  projectId,
  flag,
  groups,
  savingGroups,
  segments,
  onEdit,
  onDelete,
  onPromote,
  onGroups,
  onStatus,
  onGiveAll,
}: {
  projectId: string;
  flag: BackendFlag;
  groups: string[];
  savingGroups: boolean;
  segments: Segment[];
  onEdit: () => void;
  onDelete: () => void;
  onPromote: (key: string) => void;
  onGroups: (ids: string[]) => void;
  onStatus: (s: FlagStatus) => void;
  onGiveAll: (index: number) => void;
}) {
  const results = useFlagResults(projectId, flag.id, flag.updatedAt);
  const f = { ...toFlagView(flag, results), groups };
  const best = f.variants.find((v) => v.key === f.winner);
  const live = f.status === "active";
  const def = remainder(f.variants.map((v) => v.weight));
  const lift = best?.relativeImprovement !== undefined ? best.relativeImprovement * 100 : null;
  return (
    <article className="panel min-w-0 overflow-hidden" aria-label={`Flag ${f.key}`}>
      <header className="space-y-3 border-b bg-muted/30 p-4">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={cn(
                  "h-2.5 w-2.5 rounded-full",
                  live
                    ? "bg-primary animate-pulse"
                    : f.status === "paused"
                      ? "bg-warning"
                      : "bg-muted-foreground/40",
                )}
              />
              <h2 className="break-all font-mono text-lg font-semibold">{f.key}</h2>
              <Pill tone={statusTone[f.status]}>{f.status}</Pill>
              <Pill>{f.type}</Pill>
            </div>
            <p className="text-sm text-muted-foreground">{f.description || "No description"}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {f.status !== "archived" && (
              <Btn
                variant={live ? "ghost" : "primary"}
                onClick={() => onStatus(live ? "paused" : "active")}
                aria-label={live ? `Pause ${f.key}` : `Turn on ${f.key}`}
              >
                {live ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                {live ? "Pause" : "Turn on"}
              </Btn>
            )}
            <select
              aria-label={`Status for ${f.key}`}
              value={f.status}
              disabled={f.status === "archived"}
              onChange={(e) => onStatus(e.target.value as FlagStatus)}
              className="rounded-md border bg-card px-2 py-1.5 text-sm"
            >
              {["draft", "active", "paused", "archived"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <Btn title="Edit flag" aria-label={`Edit flag ${f.key}`} onClick={onEdit}>
              <Pencil className="h-4 w-4" />
            </Btn>
            {f.status === "draft" && (
              <Btn
                title="Delete draft"
                aria-label={`Delete flag ${f.key}`}
                variant="danger"
                onClick={onDelete}
              >
                <Trash2 className="h-4 w-4" />
              </Btn>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground">
          <span>
            default <span className="text-foreground">{JSON.stringify(f.defaultValue)}</span>
          </span>
          <span>{f.groups.length ? `${f.groups.length} groups` : "no audience"}</span>
          <span>
            {f.variants.length} variants · {def}% default
          </span>
          <span>updated {f.updated}</span>
        </div>
      </header>

      <div className="space-y-4 p-4">
        <EditStep n={1} title="Who">
          <FlagGroups flag={f} groups={segments} onChange={onGroups} disabled={savingGroups} />
        </EditStep>

        <EditStep
          n={2}
          title="What they get"
          action={
            <button className="text-xs text-primary hover:underline" onClick={onEdit}>
              Change split
            </button>
          }
        >
          <SplitBar arms={f.variants} />
          <p className="text-xs text-muted-foreground">
            In attached groups: {splitSentence(f.variants)}.
          </p>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <div className="rounded-lg border border-dashed p-2.5">
              <div className="flex items-center gap-1.5 text-xs">
                <i className="h-2 w-2 rounded-full bg-muted-foreground/25" />
                <span className="font-mono font-medium">default</span>
                <span className="ml-auto font-mono">{def}%</span>
              </div>
              <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                {JSON.stringify(f.defaultValue)}
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">gets what variants leave</div>
            </div>
            {f.variants.map((v, i) => {
              const win = best?.key === v.key;
              return (
                <div
                  key={v.key}
                  className={cn("rounded-lg border p-2.5", win && "border-primary bg-primary/5")}
                >
                  <div className="flex items-center gap-1.5 text-xs">
                    <i className={cn("h-2 w-2 rounded-full", armColors[i % armColors.length])} />
                    <span className="truncate font-mono font-medium">{v.key}</span>
                    {win && <Trophy className="h-3.5 w-3.5 text-primary" />}
                    <span className="ml-auto font-mono">{v.weight}%</span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                    {JSON.stringify(v.value)}
                  </div>
                  <div className="mt-1.5 grid grid-cols-2 gap-1 font-mono text-[11px]">
                    <div>
                      <div className="text-muted-foreground">seen</div>
                      {v.exposures > 0 ? compact(v.exposures) : "--"}
                    </div>
                    <div>
                      <div className="truncate text-muted-foreground">{f.primaryMetric}</div>
                      {(v.conversion * 100).toFixed(2)}%
                    </div>
                  </div>
                  {v.weight < 100 && (
                    <div className="mt-1.5 flex justify-end">
                      <Btn
                        className="px-2 py-0.5 text-[11px]"
                        aria-label={`Give 100% to ${v.key}`}
                        onClick={() => onGiveAll(i)}
                      >
                        Give 100%
                      </Btn>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </EditStep>

        <EditStep n={3} title="Results">
          <div className="grid grid-cols-3 gap-2">
            {[
              ["significance", `${Math.round(f.significance * 100)}%`],
              ["p-value", f.pValue.toFixed(3)],
              ["lift", lift === null ? "--" : `${lift.toFixed(1)}%`],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border bg-muted/30 px-3 py-2">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{k}</div>
                <div className="font-mono text-sm font-semibold">{v}</div>
              </div>
            ))}
          </div>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-muted"
            aria-label="Significance toward 95%"
          >
            <div
              className="h-full bg-primary"
              style={{ width: `${Math.min(100, (f.significance / 0.95) * 100)}%` }}
            />
          </div>
          {best ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm text-primary">
              <span className="flex items-center gap-2">
                <Trophy className="h-4 w-4" />
                Recommended winner: {best.key}
              </span>
              <Btn onClick={() => onPromote(best.key)}>Promote winner</Btn>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              No conclusive winner yet — needs 95% significance.
            </p>
          )}
        </EditStep>

        <FlagLlmArms
          projectId={projectId}
          flagKey={f.key}
          baseline={
            f.variants.find((v) => JSON.stringify(v.value) === JSON.stringify(f.defaultValue))?.key ??
            f.variants[0]?.key ??
            ""
          }
        />
      </div>
    </article>
  );
}
