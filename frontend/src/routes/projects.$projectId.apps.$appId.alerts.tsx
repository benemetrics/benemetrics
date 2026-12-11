import { AlertRules } from "@/components/alert-rules";
import { useOutletContext } from "react-router-dom";
import { useParams } from "@/components/app-link";
import type { AppOutlet } from "@/hooks/use-apps";
import { useProjectChannels } from "@/hooks/use-channels";

export default function AlertsPage() {
  const params = useParams();
  const { app, canWrite } = useOutletContext<AppOutlet>();
  const { channels, error: channelsError } = useProjectChannels(params.projectId);
  return (
    <div className="space-y-4">
      <title>{`${app.name} · Alerts — benemetrics`}</title>
      {channelsError && (
        <p role="alert" className="text-xs text-destructive">
          {channelsError}
        </p>
      )}
      <AlertRules
        appId={params.appId}
        canWrite={canWrite}
        channels={(channels ?? []).map((channel) => ({
          id: channel.id,
          name: channel.name,
        }))}
      />
    </div>
  );
}
