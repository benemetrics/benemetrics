import { useState } from "react";
import { call, client } from "@/lib/client";
import { TrackerConnection, type Connection } from "@/components/tracker-connection";

export function LinearConnectionForm({
  connection,
  other,
  reload,
}: {
  connection: Connection;
  other: Connection;
  reload: () => void;
}) {
  const [apiKey, setApiKey] = useState("");
  return (
    <TrackerConnection
      name="Linear"
      otherName="Jira"
      {...{ connection, other, reload }}
      intro="With a Linear API key, an issue page offers Create in Linear and finds the ticket already created for it, linking to it instead of offering another. The key is never shown again. Use a key from a dedicated Linear user: a personal key acts as the person who made it."
      fields={
        <>
          <label htmlFor="linear-api-key" className="block text-sm font-medium">
            {connection ? "New API key" : "API key"}
          </label>
          <input
            id="linear-api-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
        </>
      }
      submitLabel={connection ? "Replace key" : "Connect"}
      canSubmit={!!apiKey}
      update={() => call(client.api.settings.connections({ id: connection!.id }).patch({ apiKey }))}
      create={() => call(client.api.settings.connections.post({ name: "Linear", type: "linear", apiKey }))}
      check={() => call(client.api.settings.connections.linear.check.post({ apiKey }))}
      done={() => setApiKey("")}
      failed="Unable to save the key."
    />
  );
}
