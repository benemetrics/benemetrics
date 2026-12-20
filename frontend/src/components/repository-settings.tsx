import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { validRepoBranch, validRepoUrl } from "shared/repo";
import { Btn } from "@/components/ui-kit";
import { call, client } from "@/lib/client";

interface Repository {
  repoUrl: string | null;
  repoBranch: string | null;
}

export function RepositorySettings({
  app,
  canWrite,
  onSaved,
}: {
  app: Repository & { id: string };
  canWrite: boolean;
  onSaved: (saved: Repository) => void;
}) {
  const [repoUrl, setRepoUrl] = useState(app.repoUrl ?? "");
  const [repoBranch, setRepoBranch] = useState(app.repoBranch ?? "");
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    const body = {
      repoUrl: repoUrl.trim() === "" ? null : repoUrl.trim(),
      repoBranch: repoBranch.trim() === "" ? null : repoBranch.trim(),
    };
    if (
      (body.repoUrl !== null && !validRepoUrl(body.repoUrl)) ||
      (body.repoBranch !== null && !validRepoBranch(body.repoBranch))
    ) {
      toast.error("Check the repository URL (https://host/owner/repo) and the branch.");
      return;
    }
    setSaving(true);
    try {
      const saved = await call(client.api.apps({ appId: app.id }).repository.put(body));
      setRepoUrl(saved.repoUrl ?? "");
      setRepoBranch(saved.repoBranch ?? "");
      onSaved({ repoUrl: saved.repoUrl, repoBranch: saved.repoBranch });
      toast.success("Repository saved");
    } catch {
      toast.error("Could not save the repository");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="panel max-w-xl space-y-3 p-4 sm:p-5">
      <h2 className="font-semibold">Repository</h2>
      <fieldset disabled={!canWrite || saving} className="space-y-3">
        <label className="block space-y-1 text-sm">
          <span>Repository URL</span>
          <input type="url" placeholder="https://github.com/owner/repo" value={repoUrl} onChange={(event) => setRepoUrl(event.target.value)} className="block w-full rounded-md border bg-background px-2.5 py-2" />
        </label>
        <label className="block space-y-1 text-sm">
          <span>Branch</span>
          <input type="text" placeholder="main" value={repoBranch} onChange={(event) => setRepoBranch(event.target.value)} aria-describedby="repo-help" className="block w-full rounded-md border bg-background px-2.5 py-2" />
        </label>
        <p id="repo-help" className="text-xs text-muted-foreground">Used to link the files the AI refers to. A release that is a commit SHA is linked instead of the branch.</p>
      </fieldset>
      {canWrite && <Btn variant="primary" type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Btn>}
    </form>
  );
}
