import { Navigate, Outlet, useLocation } from "react-router-dom";
import { buildHref, Link, useNavigate, useParams } from "@/components/app-link";
import { NotFoundPage } from "@/components/not-found";
import { Copy, Pencil, RotateCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { copyToClipboard } from "@/lib/clipboard";
import { useCurrentUser } from "@/lib/oidc";
import { appDsn, appOtlpUrl } from "@/lib/api";
import { call, client } from "@/lib/client";
import { appTabs, dsnLabel, visibleAppTabs } from "@/lib/app-tabs";
import {
  useAppDetail,
  type AppOutlet,
} from "@/hooks/use-apps";
import { AppForm } from "@/components/create-forms";
import { ConfirmAction } from "@/components/confirm-action";
import { Btn, Crumbs, Pending, Pill } from "@/components/ui-kit";
import { useKnown } from "@/hooks/use-known";
import type { KnownApp } from "@/hooks/use-projects";
import { useCrashFree } from "@/hooks/use-releases";
import { crashFree } from "@/lib/data";

function AppTabs({ tabs, state }: { tabs: ReturnType<typeof visibleAppTabs>; state?: KnownApp }) {
  const params = useParams();
  return (
    <nav className="-mx-4 flex gap-1 overflow-x-auto border-b px-4">
      {tabs.map((tab) => (
        <Link
          key={tab.to}
          to={tab.to}
          params={params}
          state={state}
          activeOptions={{ exact: "exact" in tab }}
          className="whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
          activeProps={{ className: "!border-primary !text-foreground" }}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

export default function AppLayout() {
  const user = useCurrentUser();
  const params = useParams();
  const known = useKnown<KnownApp>(params.appId);
  const navigate = useNavigate();
  const location = useLocation();
  const {
    data: detail,
    notFound,
    error,
    reload,
    mutate,
  } = useAppDetail(params.projectId, params.appId);
  const [action, setAction] = useState<"rotate" | "delete" | null>(null);
  const [editing, setEditing] = useState(false);
  const [purge, setPurge] = useState(false);
  const [otlpAppId, setOtlpAppId] = useState<string | null>(null);
  // Service apps send no sessions.
  const { data: sessions } = useCrashFree(
    params.appId,
    detail?.app.id === params.appId && detail.app.platform !== "service",
  );

  if (notFound) return <NotFoundPage />;
  if (error) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{error}</p>
        <Btn onClick={reload}>Retry</Btn>
      </div>
    );
  }
  if (!detail || detail.app.id !== params.appId) {
    if (!known) return <div className="panel p-6 text-sm text-muted-foreground">Loading app…</div>;
    return (
      <div className="min-w-0 space-y-5">
        <div>
          <Crumbs
            items={[
              { label: "projects", to: "/" },
              {
                label: known.projectName,
                to: "/projects/$projectId",
                params: { projectId: params.projectId },
              },
              { label: known.name },
            ]}
          />
          <h1 className="mt-3 min-w-0 break-words text-2xl font-bold">{known.name}</h1>
          <div className="mt-2">
            <Pill>{known.platform}</Pill>
          </div>
        </div>
        <AppTabs tabs={visibleAppTabs(known, user.isAdmin)} state={known} />
        <Pending loading error={null} />
      </div>
    );
  }

  const { project, app } = detail;
  const mutateApp: typeof mutate = (update) => mutate((d) => (d.app.id === app.id ? update(d) : d));
  const canWrite = project.canWrite ?? false;
  const tabs = visibleAppTabs(app, user.isAdmin);
  if (
    appTabs.some(
      (tab) =>
        !tabs.includes(tab) && buildHref(tab.to, params) === location.pathname.replace(/\/$/, ""),
    )
  ) {
    return <Navigate replace to={buildHref("/projects/$projectId/apps/$appId", params)} />;
  }
  const appSessions = sessions?.appId === app.id ? sessions : null;
  const service = app.platform === "service";
  const shownOtlp = service || otlpAppId === app.id;
  const keyLabel = dsnLabel(app);
  const rotation = service ? keyLabel : `${keyLabel} public key`;
  const ingestLines = shownOtlp
    ? (service ? (["traces", "metrics", "logs"] as const) : (["traces", "metrics"] as const)).map(
        (signal) => [`OTLP ${signal} URL`, appOtlpUrl(app, signal)],
      )
    : [[keyLabel, appDsn(app)]];

  return (
    <div className="min-w-0 space-y-5">
      <div>
        <Crumbs
          items={[
            { label: "projects", to: "/" },
            {
              label: project.name,
              to: "/projects/$projectId",
              params: { projectId: project.id },
              state: project,
            },
            { label: app.name },
          ]}
        />
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
          <h1 className="min-w-0 break-words text-2xl font-bold">{app.name}</h1>
          {canWrite && (
            <div className="flex gap-2">
              <Btn title="Edit app" aria-label="Edit app" onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" />
              </Btn>
              <Btn
                variant="danger"
                title="Delete app"
                aria-label="Delete app"
                onClick={() => {
                  setPurge(false);
                  setAction("delete");
                }}
              >
                <Trash2 className="h-4 w-4" />
              </Btn>
            </div>
          )}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <Pill>{app.platform}</Pill>
          {appSessions && appSessions.sessionCount > 0 && (
            <Pill tone="primary">
              crash-free {crashFree(appSessions.sessionCount, appSessions.crashedSessionCount)}
            </Pill>
          )}
        </div>
        {!service && (
          <div role="tablist" className="mt-2 flex gap-1 font-mono text-[11px]">
            {[
              ["Sentry DSN", false],
              ["OpenTelemetry", true],
            ].map(([label, value]) => (
              <button
                key={String(label)}
                type="button"
                role="tab"
                aria-selected={shownOtlp === value}
                onClick={() => setOtlpAppId(value ? app.id : null)}
                className={`rounded-sm px-2 py-0.5 ${shownOtlp === value ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {ingestLines.map(([label, url], index) => (
          <div
            key={label}
            className="mt-1 grid max-w-3xl grid-cols-[minmax(0,1fr)_auto] items-center gap-2"
          >
            <Btn
              onClick={() => copyToClipboard(url!, label!)}
              className="min-w-0 bg-code px-2 py-1 font-mono text-[11px] text-muted-foreground hover:text-foreground"
              title={`Copy ${label}`}
              aria-label={`Copy ${label}`}
            >
              <span className="text-primary">{label}</span>
              <span className="min-w-0 flex-1 truncate">{url}</span>
              <Copy className="h-3 w-3 shrink-0" />
            </Btn>
            {canWrite && index === 0 && (
              <Btn
                title={`Rotate ${rotation}`}
                aria-label={`Rotate ${rotation}`}
                onClick={() => setAction("rotate")}
              >
                <RotateCw className="h-4 w-4" />
              </Btn>
            )}
          </div>
        ))}
      </div>

      {editing && (
        <AppForm
          projectName={project.name}
          app={app}
          onCancel={() => setEditing(false)}
          submit={({ name, allowedOrigins }) =>
            call(client.api.apps({ appId: app.id }).patch({ name, allowedOrigins }))
          }
          onDone={(saved) => {
            setEditing(false);
            mutateApp((d) => ({
              ...d,
              app: { ...d.app, name: saved.name, allowedOrigins: saved.allowedOrigins },
            }));
            toast.success("App saved");
          }}
        />
      )}

      <AppTabs tabs={tabs} />
      <Outlet
        key={app.id}
        context={
          {
            app,
            updateApp: (patch) => mutateApp((d) => ({ ...d, app: { ...d.app, ...patch } })),
            canWrite,
            crashFree: appSessions,
          } satisfies AppOutlet
        }
      />
      <ConfirmAction
        open={action === "rotate"}
        onClose={() => setAction(null)}
        title={`Rotate ${rotation}?`}
        description={`Replace the public key. Update your app's ${keyLabel} after rotation.`}
        label="Rotate key"
        onConfirm={async () => {
          setAction(null);
          try {
            const rotated = await call(client.api.apps({ appId: app.id })["rotate-key"].post());
            mutateApp((d) => ({ ...d, app: { ...d.app, ...rotated } }));
            toast.success(`${rotation} rotated`);
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Could not rotate the key");
          }
        }}
      />
      <ConfirmAction
        open={action === "delete"}
        onClose={() => setAction(null)}
        title={`Delete ${app.name}?`}
        description="This removes the app, its issues and alert rules. Its stored events, metrics and replays become inaccessible and are kept until the retention period expires them."
        label="Delete app"
        danger
        onConfirm={async () => {
          setAction(null);
          try {
            await call(
              client.api
                .projects({ projectId: project.id })
                .apps({ appId: app.id })
                .delete(undefined, { query: { purge: purge ? "true" : "false" } }),
            );
            toast.success("App deleted");
            navigate({
              to: "/projects/$projectId",
              params: { projectId: project.id },
            });
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Could not delete the app");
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
          Also delete its stored events, metrics and replays, about an hour from now. This cannot be
          undone.
        </label>
      </ConfirmAction>
    </div>
  );
}
