import { useOutletContext } from "react-router-dom";
import { EventReleases } from "@/components/event-releases";
import { LlmReleases } from "@/components/llm-releases";
import type { AppOutlet } from "@/hooks/use-apps";

export default function ReleasesPage() {
  const { app } = useOutletContext<AppOutlet>();
  return app.platform === "ai" ? <LlmReleases /> : <EventReleases />;
}
