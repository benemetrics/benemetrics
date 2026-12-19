import { Link, useNavigate } from "@/components/app-link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowRight, Boxes, Plus } from "lucide-react";
import { compact, issueCount } from "@/lib/data";
import { abortable, call, client } from "@/lib/client";
import {
  useProjectEvents,
  useProjects,
  type ProjectApp,
  type ProjectCounts,
} from "@/hooks/use-projects";
import { useResource } from "@/hooks/use-resource";
import { Btn, Crumbs, Pending, Pill } from "@/components/ui-kit";
import { ProjectForm } from "@/components/create-forms";
import { useCurrentUser } from "@/lib/oidc";

export default function Index() {
  const user = useCurrentUser();
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const { data, error, loading, reload, loadMore } = useProjects();
  const projects = data?.projects;
  const more = useRef<HTMLDivElement>(null);
  const next = () => loadMore().catch(() => toast.error("Failed to load more projects."));

  // Loads the next page when the end of the list scrolls into view. A new
  // observer reports the current state at once, so after each page it loads
  // another while the end is still visible.
  useEffect(() => {
    const end = more.current;
    if (!end) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void next();
    });
    observer.observe(end);
    return () => observer.disconnect();
  }, [loadMore]);

  return (
    <div className="space-y-6">
      <title>Projects — benemetrics</title>
      <div className="relative overflow-hidden rounded-xl border p-6">
        <div className="grid-bg pointer-events-none absolute inset-0 opacity-40" />
        <div className="relative flex flex-wrap items-end justify-between gap-3">
          <div>
            <Crumbs items={[{ label: "projects" }]} />
            <h1 className="mt-3 text-3xl font-bold tracking-tight">Projects</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Every project groups the apps that ship together.
            </p>
          </div>
          {user.isAdmin && (
            <Btn variant="primary" onClick={() => setCreating((v) => !v)}>
              <Plus className="h-4 w-4" />
              New project
            </Btn>
          )}
        </div>
      </div>

      {creating && (
        <ProjectForm
          onCancel={() => setCreating(false)}
          submit={(input) => call(client.api.projects.post(input))}
          onDone={(p) => {
            setCreating(false);
            navigate({ to: "/projects/$projectId", params: { projectId: p.id } });
          }}
        />
      )}

      {loading && <div className="panel p-6 text-sm text-muted-foreground">Loading projects…</div>}

      {error && (
        <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
          <p>{error}</p>
          <Btn onClick={reload}>Retry</Btn>
        </div>
      )}

      {!loading && !error && projects?.length === 0 && (
        <div className="panel p-6 text-center text-sm text-muted-foreground">
          No projects yet{user.isAdmin && " — create one to get started"}.
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {projects?.map((p) => (
          <ProjectCard key={p.id} p={p} />
        ))}
      </div>

      {data?.more && (
        <div ref={more} className="flex justify-center">
          <Btn onClick={() => void next()}>Load more projects</Btn>
        </div>
      )}
    </div>
  );
}

/**
 * A project's card: its counts come with the project; its events and its
 * first 8 apps load on their own, each with an inline loader.
 */
function ProjectCard({ p }: { p: ProjectCounts }) {
  const events = useProjectEvents(p.id);
  const apps = useResource(
    (signal) =>
      call(client.api.projects({ projectId: p.id }).apps.get({ query: { limit: "8" }, ...abortable(signal) })),
    [p.id],
    // A project without apps has no names to load.
    { enabled: p.appCount > 0, fallbackError: "Failed to load the apps." },
  );
  return (
    <Link
      to="/projects/$projectId"
      params={{ projectId: p.id }}
      state={p}
      className="panel panel-hover group block p-5"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Boxes className="h-4 w-4 text-primary" />
            <h2 className="min-w-0 break-words text-lg font-semibold">{p.name}</h2>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{p.description}</p>
        </div>
        <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-1 group-hover:text-primary" />
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Pill>{p.appCount} apps</Pill>
        <Pill tone="destructive">{issueCount(p.openIssues)} open issues</Pill>
        <Pill>
          {events.data ? compact(events.data.count) : <Pending loading={events.loading} error={events.error} />} events 24h
        </Pill>
      </div>
      <div className="mt-4 flex min-w-0 flex-wrap gap-1 break-all font-mono text-[11px] text-muted-foreground">
        {apps.data ? (
          <>
            {apps.data.map((a) => (
              <span key={a.id} className="rounded-sm bg-muted px-1.5 py-0.5">
                {a.name}
              </span>
            ))}
            {p.appCount > apps.data.length && (
              <span className="px-1.5 py-0.5">+{p.appCount - apps.data.length} more</span>
            )}
          </>
        ) : (
          p.appCount > 0 && <Pending loading={apps.loading} error={apps.error} />
        )}
      </div>
    </Link>
  );
}
