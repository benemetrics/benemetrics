import { useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { validAiSettings, type AiSettings } from "shared/ai";
import { Btn, Pending, Skeleton } from "@/components/ui-kit";
import { useAiModel } from "@/hooks/use-ai";
import { useProjectApps, useProjectDetail, useProjects } from "@/hooks/use-projects";
import { useCurrentUser } from "@/lib/oidc";
import { NotFoundError, useResource } from "@/hooks/use-resource";
import { abortable, call, client } from "@/lib/client";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const selectClass = "block w-full rounded-md border bg-background px-2.5 py-2 text-sm disabled:opacity-60";

export default function IntegrationsPage() {
  const [search, setSearch] = useSearchParams();
  const projectId = search.get("projectId") ?? "";
  const appId = search.get("appId") ?? "";
  const project = useProjectDetail(uuid.test(projectId) ? projectId : undefined);
  const projects = useProjects();
  const model = useAiModel();
  const user = useCurrentUser();
  const selectedProject = project.data?.id === projectId ? project.data : null;
  const projectOptions = projects.data?.projects ?? [];
  const projectListed = projectOptions.some(({ id }) => id === projectId);

  return (
    <section className="panel max-w-xl space-y-5 p-4 sm:p-5">
      <title>Integrations — benemetrics</title>
      <header className="space-y-1">
        <h2 className="font-semibold">AI suggestions</h2>
        {model.data?.model === null && (
          <p className="text-sm text-muted-foreground">AI is not configured on this server</p>
        )}
        {model.data?.model && (
          <p className="break-all text-sm text-muted-foreground">Model {model.data.model}</p>
        )}
      </header>
      <div className="space-y-2">
        <label className="block space-y-1 text-sm">
          <span>Project</span>
          <select
            className={selectClass}
            value={projectId}
            onChange={(event) => {
              const id = event.target.value;
              setSearch(id ? { projectId: id } : {});
            }}
            disabled={projects.loading && !projectOptions.length && !selectedProject}
          >
            <option value="">Select a project</option>
            {projectId && !projectListed && (
              <option value={projectId}>{selectedProject?.name ?? "Selected project"}</option>
            )}
            {projectOptions.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        {projects.loading && <Pending loading error={null} />}
        {projects.error && (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">Could not load projects.</p>
            <Btn onClick={projects.reload}>Retry projects</Btn>
          </div>
        )}
        {projects.data?.more && (
          <Btn onClick={() => void projects.loadMore().catch(() => toast.error("Could not load more projects"))}>
            Load more projects
          </Btn>
        )}
        {projects.data && !projectOptions.length && !selectedProject && (
          <p className="text-sm text-muted-foreground">No projects available.</p>
        )}
      </div>
      {projectId && project.error && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">Could not load the selected project.</p>
          <Btn onClick={project.reload}>Retry selected project</Btn>
        </div>
      )}
      {projectId && project.notFound && (
        <p role="alert" className="text-sm text-destructive">This project is unavailable.</p>
      )}
      {uuid.test(projectId) && !project.notFound && (
        <ProjectApps
          key={projectId}
          projectId={projectId}
          appId={uuid.test(appId) ? appId : ""}
          canWrite={user.isAdmin && Boolean(selectedProject?.canWrite) && !project.error}
          selectApp={(id) => setSearch(id ? { projectId, appId: id } : { projectId })}
        />
      )}
    </section>
  );
}

function ProjectApps({ projectId, appId, canWrite, selectApp }: {
  projectId: string;
  appId: string;
  canWrite: boolean;
  selectApp: (id: string) => void;
}) {
  const apps = useProjectApps(projectId);
  const options = apps.data?.pages.flat() ?? [];
  const listed = options.find(({ id }) => id === appId);
  // A direct link can point to an app beyond the first page of the picker.
  const linkedApp = useResource(
    async (signal) => {
      const app = await call(client.api.apps({ appId }).get(abortable(signal)));
      if (app.projectId !== projectId) throw new NotFoundError();
      return app;
    },
    [appId, projectId],
    { enabled: !!appId && Boolean(apps.data) && !listed },
  );
  const selected = listed ?? (linkedApp.data?.id === appId ? linkedApp.data : null);

  return (
    <>
      <div className="space-y-2">
        <label className="block space-y-1 text-sm">
          <span>App</span>
          <select
            className={selectClass}
            value={appId}
            onChange={(event) => selectApp(event.target.value)}
            disabled={apps.loading && !options.length}
          >
            <option value="">Select an app</option>
            {appId && !listed && <option value={appId}>{selected?.name ?? "Selected app"}</option>}
            {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        {(apps.loading || (!listed && linkedApp.loading)) && <Pending loading error={null} />}
        {(apps.error || apps.notFound) && (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">Could not load apps.</p>
            <Btn onClick={apps.reload}>Retry apps</Btn>
          </div>
        )}
        {apps.data?.more && (
          <Btn onClick={() => void apps.loadMore().catch(() => toast.error("Could not load more apps"))}>
            Load more apps
          </Btn>
        )}
        {apps.data && !options.length && !selected && (
          <p className="text-sm text-muted-foreground">No apps in this project.</p>
        )}
        {appId && apps.data && !selected && !linkedApp.loading && linkedApp.notFound && (
          <p role="alert" className="text-sm text-destructive">This app is unavailable in the selected project.</p>
        )}
        {appId && !selected && linkedApp.error && (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">Could not load the selected app.</p>
            <Btn onClick={linkedApp.reload}>Retry selected app</Btn>
          </div>
        )}
      </div>
      {selected && <AppSettings key={selected.id} appId={selected.id} canWrite={canWrite} />}
    </>
  );
}

function AppSettings({ appId, canWrite }: { appId: string; canWrite: boolean }) {
  const settings = useResource(
    (signal) => call(client.api.apps({ appId })["ai-settings"].get(abortable(signal))),
    [appId],
  );
  if (settings.error || settings.notFound) {
    return (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">Could not load AI settings.</p>
        <Btn onClick={settings.reload}>Retry AI settings</Btn>
      </div>
    );
  }
  if (settings.loading || !settings.data) return <Skeleton className="h-24 w-full" />;
  return <SettingsForm appId={appId} settings={settings.data} canWrite={canWrite} />;
}

function SettingsForm({ appId, settings, canWrite }: { appId: string; settings: AiSettings; canWrite: boolean }) {
  const [limit, setLimit] = useState(String(settings.dailyLimit ?? ""));
  const [rate, setRate] = useState(String(settings.autoMinRate ?? ""));
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    const body = { dailyLimit: limit === "" ? null : Number(limit), autoMinRate: rate === "" ? null : Number(rate) };
    if (!validAiSettings(body)) {
      toast.error("Enter a positive daily limit before setting an event rate.");
      return;
    }
    setSaving(true);
    try {
      const updated = await call(client.api.apps({ appId })["ai-settings"].put(body));
      setLimit(String(updated.dailyLimit ?? ""));
      setRate(String(updated.autoMinRate ?? ""));
      toast.success("AI settings saved");
    } catch {
      toast.error("Could not save AI settings");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3 border-t pt-5">
      <fieldset disabled={!canWrite || saving} className="space-y-3">
        <label className="block space-y-1 text-sm">
          <span>Suggestions per UTC day</span>
          <input type="number" min="1" value={limit} onChange={(event) => setLimit(event.target.value)} className="block w-full rounded-md border bg-background px-2.5 py-2" />
        </label>
        <label className="block space-y-1 text-sm">
          <span>Minimum events per minute</span>
          <input type="number" min="0" step="any" value={rate} onChange={(event) => setRate(event.target.value)} aria-describedby="ai-rate-help" className="block w-full rounded-md border bg-background px-2.5 py-2" />
        </label>
        <p id="ai-rate-help" className="text-xs text-muted-foreground">Leave the rate blank to turn off automatic suggestions.</p>
      </fieldset>
      {canWrite && <Btn variant="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Btn>}
    </form>
  );
}
