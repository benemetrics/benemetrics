import { useState } from "react";
import { call, client } from "@/lib/client";
import { TrackerConnection, type Connection } from "@/components/tracker-connection";

const inputClass =
  "w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";

export function JiraConnectionForm({
  connection,
  other,
  reload,
}: {
  connection: Connection;
  other: Connection;
  reload: () => void;
}) {
  const [site, setSite] = useState(connection?.siteUrl ?? "");
  const [email, setEmail] = useState(connection?.email ?? "");
  const [apiToken, setApiToken] = useState("");
  const siteUrl = (/^https?:\/\//i.test(site.trim()) ? site.trim() : `https://${site.trim()}`)
    .toLowerCase()
    .replace(/\/+$/, "");
  const access = { siteUrl, email: email.trim(), apiToken: apiToken.trim() };

  return (
    <TrackerConnection
      name="Jira"
      otherName="Linear"
      {...{ connection, other, reload }}
      intro="With a Jira Cloud site and an API token, an issue page offers Create in Jira, prefilled with the issue, and finds the ticket already created for it. Each project picks its Jira project on its own page. The token is never shown again. Create it from a dedicated Atlassian account: a token acts as the person who made it."
      status={
        connection?.type === "jira" && (
          <>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Site</dt>
              <dd>{connection.siteUrl}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Account</dt>
              <dd>{connection.email}</dd>
            </div>
          </>
        )
      }
      fields={
        <>
          <label htmlFor="jira-site" className="block text-sm font-medium">
            Site
          </label>
          <input
            id="jira-site"
            placeholder="yourteam.atlassian.net"
            value={site}
            readOnly={!!connection}
            onChange={(e) => setSite(e.target.value)}
            className={inputClass}
          />
          <label htmlFor="jira-email" className="block text-sm font-medium">
            Account email
          </label>
          <input
            id="jira-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={inputClass}
          />
          <label htmlFor="jira-token" className="block text-sm font-medium">
            {connection ? "New API token" : "API token"}
          </label>
          <input
            id="jira-token"
            type="password"
            autoComplete="off"
            value={apiToken}
            onChange={(e) => setApiToken(e.target.value)}
            className={`${inputClass} font-mono`}
          />
        </>
      }
      submitLabel={connection ? "Save changes" : "Connect"}
      canSubmit={!!site.trim() && !!email.trim() && !!apiToken.trim()}
      update={() => call(client.api.settings.connections({ id: connection!.id }).jira.put(access))}
      check={() => call(client.api.settings.connections.jira.check.post(access))}
      create={() => call(client.api.settings.connections.post({ name: "Jira", type: "jira", ...access }))}
      saved={["Jira connection updated", "Jira connected"]}
      done={() => setApiToken("")}
      failed="Unable to save the Jira connection."
    />
  );
}
