import { Link, useNavigate, useParams } from "@/components/app-link";
import { useEffect, useRef, useState } from "react";
import { Code2, Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AppForm, ProjectForm, type AppFormResult } from "@/components/create-forms";
import { ConfirmAction } from "@/components/confirm-action";
import { ProjectChannels } from "@/components/project-channels";
import { ProjectTrackerLink } from "@/components/project-tracker-link";
import { NotFoundPage } from "@/components/not-found";
import { Btn, Crumbs, Pending, Pill, Sparkline, Stat } from "@/components/ui-kit";
import { compact, crashFree, issueCount } from "@/lib/data";
import { call, client } from "@/lib/client";
import { lastDayByHour } from "@/lib/time";
import { useCurrentUser } from "@/lib/oidc";
import { useKnown } from "@/hooks/use-known";
import {
  useAppReleases,
  useDuplication,
  useProjectApps,
  useProjectDetail,
  useProjectEvents,
  type KnownApp,
  type ProjectApp,
  type ProjectCounts,
} from "@/hooks/use-projects";

export default function ProjectPage() {
  const user = useCurrentUser();
  const { projectId } = useParams();
  const navigate = useNavigate();
  const { data, notFound, error, reload } = useProjectDetail(projectId);
  const known = useKnown<ProjectCounts>(projectId);
  const p = data?.id === projectId ? data : known;
  const { progress, done } = useDuplication(projectId);
  // Bumped once a copy finishes, so its apps list loads again from the top.
  const [appsKey, setAppsKey] = useState(0);
  useEffect(() => {
    if (!done) return;
    reload();
    setAppsKey((key) => key + 1);
  }, [done, reload]);
  const [form, setForm] = useState<"app" | "project" | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [purge, setPurge] = useState(false);
  const [duplicating, setDuplicating] = useState(false);

  if (notFound) return <NotFoundPage />;
  if (error) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{error}</p>
        <Btn onClick={reload}>Retry</Btn>
      </div>
    );
  }
  if (!p) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading project…</div>;
  }

  return (
    <div key={p.id} className="space-y-6">
      <title>{`${p.name} — benemetrics`}</title>
      <div>
        <Crumbs items={[{ label: "projects", to: "/" }, { label: p.name }]} />
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
          <h1 className="min-w-0 break-words text-3xl font-bold">{p.name}</h1>
          <div className="flex shrink-0 gap-2">
            <Btn
              title="Edit project"
              aria-label="Edit project"
              disabled={!p.canWrite}
              onClick={() => setForm(form === "project" ? null : "project")}
            >
              <Pencil className="h-4 w-4" />
            </Btn>
            {user.isAdmin && (
              <>
                <Btn
                  title="Duplicate project"
                  aria-label="Duplicate project"
                  disabled={duplicating}
                  onClick={async () => {
                    setDuplicating(true);
                    try {
                      const copy = await call(
                        client.api.projects({ projectId: p.id }).duplicate.post({}),
                      );
                      toast.success("Project duplicated; its apps are being copied");
                      navigate({
                        to: "/projects/$projectId",
                        params: { projectId: copy.id },
                      });
                    } catch (cause) {
                      toast.error(
                        cause instanceof Error ? cause.message : "Could not duplicate project",
                      );
                    } finally {
                      setDuplicating(false);
                    }
                  }}
                >
                  <Copy className="h-4 w-4" />
                </Btn>
                <Btn
                  variant="danger"
                  title="Delete project"
                  aria-label="Delete project"
                  onClick={() => {
                    setPurge(false);
                    setDeleting(true);
                  }}
                >
                  <Trash2 className="h-4 w-4" />
                </Btn>
              </>
            )}
          </div>
        </div>
        <p className="text-sm text-muted-foreground">{p.description}</p>
        <div className="mt-3">
          <ProjectTrackerLink projectId={p.id} canWrite={p.canWrite} />
        </div>
      </div>

      {form === "project" && (
        <ProjectForm
          project={p}
          onCancel={() => setForm(null)}
          submit={(input) => call(client.api.projects({ projectId: p.id }).patch(input))}
          onDone={() => {
            setForm(null);
            reload();
            toast.success("Project saved");
          }}
        />
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Apps" value={p.appCount} />
        <Stat label="Open issues" value={issueCount(p.openIssues)} />
        <ProjectEvents projectId={p.id} />
        <Link
          to="/projects/$projectId/flags"
          params={{ projectId: p.id }}
          className="panel-hover block rounded-[inherit]"
        >
          <Stat label="Feature flags →" value={p.flags} />
        </Link>
      </div>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Apps</h2>
          {p.canWrite && (
            <Btn variant="primary" onClick={() => setForm(form === "app" ? null : "app")}>
              <Plus className="h-4 w-4" />
              New app
            </Btn>
          )}
        </div>
        {form === "app" && (
          <div className="mb-3">
            <AppForm
              projectName={p.name}
              onCancel={() => setForm(null)}
              submit={({ name, platform }) =>
                call(client.api.projects({ projectId: p.id }).apps.post({ name, platform }))
              }
              onDone={(a) =>
                navigate({
                  to: "/projects/$projectId/apps/$appId",
                  params: { projectId: p.id, appId: a.id },
                })
              }
            />
          </div>
        )}
        {progress && (
          <DuplicationProgress copied={progress.copied} total={progress.copied + progress.remaining} />
        )}
        {p.appCount === 0 && !progress && form !== "app" && (
          <div className="panel p-6 text-center text-sm text-muted-foreground">
            No apps yet{p.canWrite && " — create one to get a DSN"}.
          </div>
        )}
        <ProjectApps key={appsKey} projectId={p.id} projectName={p.name} />
      </section>

      <ProjectChannels projectId={p.id} canWrite={!!p.canWrite} />

      <ConfirmAction
        open={deleting}
        onClose={() => setDeleting(false)}
        title={`Delete ${p.name}?`}
        description="This removes the project and all of its apps, feature flags, segments and alert channels. The apps' stored events, metrics and replays become inaccessible and are kept until the retention period expires them."
        label="Delete project"
        danger
        onConfirm={async () => {
          try {
            await call(client.api.projects({ projectId: p.id }).delete(undefined, { query: { purge: purge ? "true" : "false" } }));
            toast.success("Project deleted");
            navigate({ to: "/" });
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Could not delete project");
          }
        }}
      >
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 accent-destructive"
            checked={purge}
            onChange={(e) => setPurge(e.target.checked)}
          />
          Also delete the apps' stored events, metrics and replays, about an hour from now. This
          cannot be undone.
        </label>
      </ConfirmAction>
    </div>
  );
}

/**
 * The project's apps, oldest first, a page at a time: the next page loads
 * when the end of the list scrolls into view. A project holds any number.
 */
function ProjectApps({ projectId, projectName }: { projectId: string; projectName: string }) {
  const { data, error, reload, loadMore } = useProjectApps(projectId);
  const end = useRef<HTMLDivElement>(null);
  const next = () => loadMore().catch(() => toast.error("Failed to load more apps."));

  // A new observer reports the current state at once, so after each page it
  // loads another while the end is still visible.
  useEffect(() => {
    const node = end.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void next();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [loadMore]);

  if (error) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{error}</p>
        <Btn onClick={reload}>Retry</Btn>
      </div>
    );
  }
  return (
    <>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {data?.pages.map((apps) => (
          <AppsPage
            key={apps[0]?.id ?? "empty"}
            projectId={projectId}
            projectName={projectName}
            apps={apps}
          />
        ))}
      </div>
      {data?.more && (
        <div ref={end} className="mt-3 flex justify-center">
          <Btn onClick={() => void next()}>Load more apps</Btn>
        </div>
      )}
    </>
  );
}

/** The project's events of the last day, loaded on its own. */
function ProjectEvents({ projectId }: { projectId: string }) {
  const { data, loading, error } = useProjectEvents(projectId);
  return (
    <Stat
      label="Events 24h"
      value={data ? compact(data.count) : <Pending loading={loading} error={error} />}
    />
  );
}

/** A page of the project's apps: their releases load after the page, inline. */
function AppsPage({
  projectId,
  projectName,
  apps,
}: {
  projectId: string;
  projectName: string;
  apps: ProjectApp[];
}) {
  const releases = useAppReleases(projectId, apps);
  return apps.map((a) => {
    const stats = releases.data?.get(a.id);
    return <Link
      key={a.id}
      to="/projects/$projectId/apps/$appId"
      params={{ projectId, appId: a.id }}
      state={{ ...a, projectName } satisfies KnownApp}
      className="panel panel-hover block p-4"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <div className="flex min-w-0 items-center gap-2 font-semibold">
          <Code2 className="h-4 w-4 shrink-0 text-primary" />
          <span className="truncate">{a.name}</span>
        </div>
        <Pill>{a.platform}</Pill>
      </div>
      <div className="mt-3 flex items-end justify-between">
        <div className="space-y-1 text-xs text-muted-foreground">
          <div>
            <span className="text-destructive">{issueCount(a.openIssues)}</span> unresolved
          </div>
          {stats && stats.sessionCount > 0 && (
            <div>crash-free <span className="text-primary">{crashFree(stats.sessionCount, stats.crashedSessionCount)}</span></div>
          )}
          <div className="font-mono">
            {releases.data ? (
              stats?.release || "no releases"
            ) : (
              <Pending loading={releases.loading} error={releases.error} />
            )}
          </div>
        </div>
        {releases.data && <Sparkline data={lastDayByHour(stats?.trend ?? [])} label={`${a.name}: events in the last 24 hours`} />}
      </div>
    </Link>;
  });
}

/** A copy's apps being copied: how many so far, of how many in all. */
function DuplicationProgress({ copied, total }: { copied: number; total: number }) {
  return (
    <div className="panel mb-3 space-y-2 p-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span>Copying apps…</span>
        <span className="font-mono text-xs text-muted-foreground">
          {copied} of {total}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Copying apps"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={copied}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full bg-primary transition-[width]"
          style={{ width: `${total ? (copied / total) * 100 : 0}%` }}
        />
      </div>
    </div>
  );
}
