import { useState } from "react";
import { toast } from "sonner";
import { Btn } from "@/components/ui-kit";
import { ConfirmAction } from "@/components/confirm-action";
import { call, client } from "@/lib/client";
import type { useConnection } from "@/hooks/use-connections";

type Connection = ReturnType<typeof useConnection>["connection"];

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
  const [projects, setProjects] = useState<{ id: string; key: string; name: string }[]>([]);
  const [issueTypes, setIssueTypes] = useState<{ id: string; name: string }[]>([]);
  const [projectId, setProjectId] = useState("");
  const [issueTypeId, setIssueTypeId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState(false);
  const [replacing, setReplacing] = useState(false);

  const siteUrl = (/^https?:\/\//i.test(site.trim()) ? site.trim() : `https://${site.trim()}`)
    .toLowerCase()
    .replace(/\/+$/, "");
  const access = { siteUrl, email: email.trim(), apiToken: apiToken.trim() };
  const project = projects.find((candidate) => candidate.id === projectId);

  const edit = (change: () => void) => {
    change();
    setProjects([]);
    setIssueTypes([]);
    setProjectId("");
    setIssueTypeId("");
  };

  const attempt = async (run: () => Promise<void>, fallback: string) => {
    setError("");
    setBusy(true);
    try {
      await run();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  const loadProjects = () =>
    attempt(async () => {
      setProjects(await call(client.api.settings.connections.jira.projects.post(access)));
    }, "Unable to load the projects.");

  const chooseProject = (id: string) =>
    attempt(async () => {
      setProjectId(id);
      setIssueTypeId("");
      setIssueTypes(await call(client.api.settings.connections.jira["issue-types"].post({ ...access, projectId: id })));
    }, "Unable to load the issue types.");

  const save = () =>
    attempt(async () => {
      const config = { ...access, projectId, projectKey: project!.key, issueTypeId };
      if (connection) await call(client.api.settings.connections({ id: connection.id }).jira.put(config));
      else {
        if (other) await call(client.api.settings.connections({ id: other.id }).delete());
        await call(client.api.settings.connections.post({ name: "Jira", type: "jira", ...config })).catch((cause) => {
          if (other) reload();
          throw cause;
        });
      }
      edit(() => setApiToken(""));
      toast.success(connection ? "Jira connection updated" : "Jira connected");
      reload();
    }, "Unable to save the Jira connection.");

  const remove = async () => {
    if (!connection) return;
    try {
      await call(client.api.settings.connections({ id: connection.id }).delete());
      toast.success("Jira disconnected");
      reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Unable to remove the connection.");
    }
  };

  return (
    <div className="space-y-6">
      <p className="max-w-lg text-sm text-muted-foreground">
        With a Jira Cloud site and an API token, an issue page offers Create in Jira, prefilled for the project
        and issue type you pick, and finds the ticket already created for it. The token is never shown again.
        Create it from a dedicated Atlassian account: a token acts as the person who made it.
      </p>
      <dl className="max-w-lg space-y-3 border-y py-4 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Status</dt>
          <dd>{connection ? "Connected" : "Not connected"}</dd>
        </div>
        {connection?.type === "jira" && (
          <>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Site</dt>
              <dd>{connection.siteUrl}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Account</dt>
              <dd>{connection.email}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Project</dt>
              <dd>{connection.projectKey}</dd>
            </div>
          </>
        )}
      </dl>
      <form
        className="max-w-lg space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (other) setReplacing(true);
          else void save();
        }}
      >
        <label htmlFor="jira-site" className="block text-sm font-medium">
          Site
        </label>
        <input
          id="jira-site"
          placeholder="yourteam.atlassian.net"
          value={site}
          onChange={(e) => edit(() => setSite(e.target.value))}
          className={inputClass}
        />
        <label htmlFor="jira-email" className="block text-sm font-medium">
          Account email
        </label>
        <input
          id="jira-email"
          type="email"
          value={email}
          onChange={(e) => edit(() => setEmail(e.target.value))}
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
          onChange={(e) => edit(() => setApiToken(e.target.value))}
          className={`${inputClass} font-mono`}
        />
        <Btn
          type="button"
          disabled={busy || !site.trim() || !email.trim() || !apiToken.trim()}
          onClick={() => void loadProjects()}
        >
          Load projects
        </Btn>
        {projects.length > 0 && (
          <>
            <label htmlFor="jira-project" className="block text-sm font-medium">
              Project
            </label>
            <select
              id="jira-project"
              value={projectId}
              onChange={(e) => void chooseProject(e.target.value)}
              className={inputClass}
            >
              <option value="" disabled>
                Choose a project
              </option>
              {projects.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.key} — {candidate.name}
                </option>
              ))}
            </select>
          </>
        )}
        {issueTypes.length > 0 && (
          <>
            <label htmlFor="jira-issue-type" className="block text-sm font-medium">
              Issue type
            </label>
            <select
              id="jira-issue-type"
              value={issueTypeId}
              onChange={(e) => setIssueTypeId(e.target.value)}
              className={inputClass}
            >
              <option value="" disabled>
                Choose an issue type
              </option>
              {issueTypes.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </select>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Btn type="submit" variant="primary" disabled={busy || !projectId || !issueTypeId}>
            {connection ? "Save changes" : "Connect"}
          </Btn>
          {connection && (
            <Btn type="button" variant="danger" onClick={() => setRemoving(true)}>
              Remove connection
            </Btn>
          )}
        </div>
      </form>
      <ConfirmAction
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() => void remove()}
        title="Remove the Jira connection"
        description="Issue pages show no tracker button until one is connected again."
        label="Remove"
        danger
      />
      <ConfirmAction
        open={replacing}
        onClose={() => setReplacing(false)}
        onConfirm={() => void save()}
        title="Replace Linear with Jira"
        description="Issue pages will use Jira from now on. The Linear connection and its key are removed."
        label="Replace"
        danger
      />
    </div>
  );
}
