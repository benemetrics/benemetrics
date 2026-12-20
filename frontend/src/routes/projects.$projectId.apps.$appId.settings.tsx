import { useOutletContext } from "react-router-dom";
import { RepositorySettings } from "@/components/repository-settings";
import { SourceMapTokenPanel } from "@/components/source-map-token";
import type { AppOutlet } from "@/hooks/use-apps";

export default function SettingsPage() {
  const { app, updateApp, canWrite } = useOutletContext<AppOutlet>();
  return (
    <div className="space-y-5">
      <title>{`${app.name} · Settings — benemetrics`}</title>
      <RepositorySettings key={app.id} app={app} canWrite={canWrite} onSaved={updateApp} />
      {app.platform !== "service" && <SourceMapTokenPanel key={app.id} appId={app.id} />}
    </div>
  );
}
