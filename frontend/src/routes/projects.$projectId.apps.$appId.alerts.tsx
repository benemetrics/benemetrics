import { AlertRules } from "@/components/alert-rules";
import { useParams } from "@/components/app-link";
import { useProjectChannels } from "@/hooks/use-channels";

export default function AlertsPage() {
  const params = useParams();
  const { channels, error: channelsError } = useProjectChannels(params.projectId);
  return (
    <div className="space-y-4">
      {channelsError && (
        <p role="alert" className="text-xs text-destructive">
          {channelsError}
        </p>
      )}
      <AlertRules
        appId={params.appId}
        channels={(channels ?? []).map((channel) => ({
          id: channel.id,
          name: channel.name,
        }))}
      />
    </div>
  );
}
