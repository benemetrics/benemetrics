import { useState } from "react";
import { toast } from "sonner";
import { call, client } from "@/lib/client";
import { useTracker } from "@/hooks/use-issues";
import { useProjectTrackerLink, useTrackerOptions } from "@/hooks/use-projects";

export function ProjectTrackerLink({ projectId, canWrite }: { projectId: string; canWrite: boolean }) {
  const { tracker } = useTracker();
  const enabled = canWrite && !!tracker?.type;
  const { link, reload } = useProjectTrackerLink(projectId, enabled);
  const { options, error } = useTrackerOptions(projectId, enabled);
  const [failure, setFailure] = useState("");

  if (!enabled) return null;

  const label = tracker?.type === "jira" ? "Jira project" : "Linear team";
  const choose = async (externalId: string) => {
    setFailure("");
    try {
      const chosen = options.find((option) => option.id === externalId);
      const target = client.api.projects({ projectId })["tracker-link"];
      if (chosen) {
        const issueTypeId = (chosen as { issueTypeId?: string }).issueTypeId;
        await call(target.put({ externalId: chosen.id, externalKey: chosen.key, ...(issueTypeId && { issueTypeId }) }));
      }
      else await call(target.delete());
      toast.success(chosen ? "Tracker link saved" : "Tracker link removed");
      reload();
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : "Unable to save the tracker link.");
    }
  };

  return (
    <div className="space-y-2 text-sm">
      <label htmlFor="project-tracker-link" className="block font-medium">
        {label}
      </label>
      <select
        id="project-tracker-link"
        value={link?.externalId ?? ""}
        onChange={(event) => void choose(event.target.value)}
        className="w-full max-w-sm rounded-md border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
      >
        <option value="">Not linked</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.key} — {option.name}
          </option>
        ))}
      </select>
      {(error || failure) && (
        <p role="alert" className="text-destructive">
          {failure || error}
        </p>
      )}
    </div>
  );
}
