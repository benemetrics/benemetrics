import { useOutletContext } from "react-router-dom";
import { AppAiSettings } from "@/components/ai-settings";
import type { AppOutlet } from "@/hooks/use-apps";
import { useCurrentUser } from "@/lib/oidc";

export default function AiPage() {
  const { app, canWrite } = useOutletContext<AppOutlet>();
  const user = useCurrentUser();
  return <><title>{`${app.name} · AI — benemetrics`}</title><AppAiSettings key={app.id} appId={app.id} canWrite={user.isAdmin && canWrite} /></>;
}
