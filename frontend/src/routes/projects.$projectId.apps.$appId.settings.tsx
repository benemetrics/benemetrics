import { useOutletContext } from "react-router-dom";
import { LlmSettings } from "@/components/llm-settings";
import { RepositorySettings } from "@/components/repository-settings";
import { SourceMapTokenPanel } from "@/components/source-map-token";
import type { AppOutlet } from "@/hooks/use-apps";
import { useCurrentUser } from "@/lib/oidc";

export default function SettingsPage() {
  const { app, updateApp } = useOutletContext<AppOutlet>();
  const user = useCurrentUser();
  return (
    <div className="space-y-5">
      <title>{`${app.name} · Settings — benemetrics`}</title>
      <RepositorySettings key={app.id} app={app} canWrite={user.isAdmin} onSaved={updateApp} />
      {app.platform === "ai" && <LlmSettings key={app.id} app={app} canWrite={user.isAdmin} onSaved={updateApp} />}
      {(app.platform === "frontend" || app.platform === "backend" || app.platform === "mobile") && <SourceMapTokenPanel key={app.id} appId={app.id} />}
    </div>
  );
}
