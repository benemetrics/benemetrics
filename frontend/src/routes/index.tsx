import { Link, useNavigate } from "@/components/app-link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowRight, Boxes, Plus } from "lucide-react";
import { compact, issueCount } from "@/lib/data";
import { api } from "@/lib/api";
import { useProjectsOverview, type ProjectRecord } from "@/hooks/use-projects";
import { Btn, Crumbs, Pill } from "@/components/ui-kit";
import { ProjectForm } from "@/components/create-forms";
import { currentUser } from "@/lib/oidc";

export default function Index() {
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const { data, error, loading, reload, loadMore } = useProjectsOverview();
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
          {currentUser().isAdmin && (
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
          submit={(input) => api.post<ProjectRecord>("/api/projects", input)}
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
          No projects yet{currentUser().isAdmin && " — create one to get started"}.
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {projects?.map((p) => (
          <Link
            key={p.id}
            to="/projects/$projectId"
            params={{ projectId: p.id }}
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
              <Pill>{compact(p.events24h)} events 24h</Pill>
            </div>
            <div className="mt-4 flex min-w-0 flex-wrap gap-1 break-all font-mono text-[11px] text-muted-foreground">
              {p.apps.map((a) => (
                <span key={a.id} className="rounded-sm bg-muted px-1.5 py-0.5">
                  {a.name}
                </span>
              ))}
              {p.appCount > p.apps.length && (
                <span className="px-1.5 py-0.5">+{p.appCount - p.apps.length} more</span>
              )}
            </div>
          </Link>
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
