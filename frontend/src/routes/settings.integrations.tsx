import { useState } from "react";
import { Plug } from "lucide-react";
import { Btn } from "@/components/ui-kit";
import { LinearConnectionForm } from "@/components/linear-connection-form";
import { JiraConnectionForm } from "@/components/jira-connection-form";
import { AlertConnections } from "@/components/alert-connections";
import { AiConnection } from "@/components/ai-connection";
import { useConnection } from "@/hooks/use-connections";

const trackers = [
  { type: "linear", label: "Linear" },
  { type: "jira", label: "Jira" },
] as const;

export default function IntegrationsPage() {
  const { connection, loading, error, reload } = useConnection();
  const [chosen, setChosen] = useState<"linear" | "jira" | null>(null);

  if (loading) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading integrations…</div>;
  }
  if (error) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{error}</p>
        <Btn onClick={reload}>Retry</Btn>
      </div>
    );
  }

  const active = chosen ?? connection?.type ?? "linear";
  const form = {
    connection: connection?.type === active ? connection : null,
    other: connection && connection.type !== active ? connection : null,
    reload,
  };

  return (
    <section className="space-y-6">
      <title>Integrations — benemetrics</title>
      <div className="flex items-center gap-3">
        <Plug className="h-5 w-5 text-muted-foreground" />
        <h2 className="font-semibold">Issue tracker</h2>
      </div>
      <div role="tablist" className="flex max-w-lg gap-1 border-b">
        {trackers.map(({ type, label }) => (
          <button
            key={type}
            type="button"
            role="tab"
            aria-selected={active === type}
            aria-label={connection?.type === type ? `${label} (connected)` : label}
            onClick={() => setChosen(type)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
              active === type ? "border-primary text-foreground" : "border-transparent text-muted-foreground"
            }`}
          >
            {label}
            {connection?.type === type && (
              <span aria-hidden className="ml-2 inline-block h-1.5 w-1.5 rounded-full bg-primary align-middle" />
            )}
          </button>
        ))}
      </div>
      {active === "jira" ? <JiraConnectionForm {...form} /> : <LinearConnectionForm {...form} />}
      <AlertConnections />
      <AiConnection />
    </section>
  );
}
