import { AlertRules } from "@/components/alert-rules";
import { useOutletContext } from "react-router-dom";
import { useParams } from "@/components/app-link";
import type { AppOutlet } from "@/hooks/use-apps";

export default function AlertsPage() {
  const params = useParams();
  const { app, canWrite } = useOutletContext<AppOutlet>();
  return <><title>{`${app.name} · Alerts — benemetrics`}</title><AlertRules appId={params.appId} projectId={params.projectId} canWrite={canWrite} /></>;
}
