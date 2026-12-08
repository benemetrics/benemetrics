import { useEffect, useRef, useState } from "react";
import { Check, FolderKanban, KeyRound, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Btn } from "@/components/ui-kit";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { ConfirmAction } from "@/components/confirm-action";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  usePermissions,
  useProjectSearch,
  type PermissionGrantRecord,
  type PermissionRuleRecord,
  type ProjectOption,
} from "@/hooks/use-permissions";

/** A rule or grant write: the projects it adds and removes, not the whole list. */
type ScopePatch<T> = Partial<Omit<T, "projects">> & {
  addProjectIds?: string[];
  removeProjectIds?: string[];
};

const toggled = (project: ProjectOption, on: boolean) =>
  on ? { addProjectIds: [project.id] } : { removeProjectIds: [project.id] };

function ProjectChip({ name, onRemove }: { name: string; onRemove?: () => void }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-full border py-1 pl-2.5 text-xs font-medium",
        onRemove ? "pr-1" : "pr-2.5",
        "border-primary/25 bg-accent text-accent-foreground",
      )}
    >
      <FolderKanban className="h-3 w-3 shrink-0 opacity-70" />
      <span className="truncate">{name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
          className="flex h-4 w-4 items-center justify-center rounded-full hover:bg-destructive/15 hover:text-destructive"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

function ProjectPicker({
  selected,
  source,
  onToggle,
  label,
}: {
  selected: ProjectOption[];
  /** The rule or grant being edited, whose links the search marks. */
  source?: string | undefined;
  /** Resolves false when the change was not saved. */
  onToggle: (project: ProjectOption, on: boolean) => void | Promise<boolean>;
  label: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {selected.map((project) => (
        <ProjectChip
          key={project.id}
          name={project.name}
          onRemove={() => onToggle(project, false)}
        />
      ))}
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            className="inline-flex items-center gap-1 rounded-full border border-dashed px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-primary"
          >
            <Plus className="h-3 w-3" />
            {selected.length ? "Add" : "Add project"}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-60 p-1">
          <ProjectSearch selected={selected} source={source} onToggle={onToggle} />
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * The picker's list: searches as the admin types (by name prefix; empty
 * lists every project) and loads the next page when its end scrolls into
 * view. It mounts with the open popover, so a closed picker asks nothing.
 */
function ProjectSearch({
  selected,
  source,
  onToggle,
}: {
  selected: ProjectOption[];
  source?: string | undefined;
  onToggle: (project: ProjectOption, on: boolean) => void | Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const { data, error, loadMore, mutate } = useProjectSearch(query.trim(), source);
  const end = useRef<HTMLDivElement>(null);
  const next = () => loadMore().catch(() => toast.error("Failed to load more projects."));

  // A new observer reports the current state at once, so after each page it
  // loads another while the end is still visible.
  useEffect(() => {
    const node = end.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) void next();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [loadMore]);

  return (
    <>
      <input
        autoFocus
        aria-label="Search projects"
        placeholder="Search projects"
        value={query}
        maxLength={200}
        onChange={(e) => setQuery(e.target.value)}
        className="mb-1 w-full rounded-sm border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary"
      />
      <div className="max-h-64 overflow-y-auto">
        {data?.projects.map((project) => {
          // The server's mark when the search names a source (it sees every
          // link, not only the 200 the list names), else the selection.
          const on = project.linked ?? selected.some(({ id }) => id === project.id);
          return (
            <button
              key={project.id}
              type="button"
              role="menuitemcheckbox"
              aria-checked={on}
              onClick={async () => {
                if (project.linked === undefined) return void onToggle(project, !on);
                // Marked at once, and unmarked again if the save fails.
                const mark = (linked: boolean) =>
                  mutate((current) => ({
                    ...current,
                    projects: current.projects.map((row) =>
                      row.id === project.id ? { ...row, linked } : row,
                    ),
                  }));
                mark(!on);
                if ((await onToggle(project, !on)) === false) mark(on);
              }}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted"
            >
              <span
                className={cn(
                  "flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border",
                  on ? "border-primary bg-primary text-primary-foreground" : "border-input",
                )}
              >
                {on && <Check className="h-3 w-3" />}
              </span>
              <span className="truncate">{project.name}</span>
            </button>
          );
        })}
        {data?.projects.length === 0 && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">No projects match</p>
        )}
        {error && (
          <p role="alert" className="px-2 py-1.5 text-xs text-destructive">
            {error}
          </p>
        )}
        {data?.more && (
          <div ref={end} className="flex justify-center py-1">
            <Btn onClick={() => void next()}>More</Btn>
          </div>
        )}
      </div>
    </>
  );
}

const inputCls =
  "w-full rounded-md border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";

export default function PermissionsPage() {
  const { rules, grants, error, loading, reload } = usePermissions();
  const [userId, setUserId] = useState("");
  const [newIdentity, setNewIdentity] = useState("");
  const [newName, setNewName] = useState("");
  const [newOidc, setNewOidc] = useState("");
  const [newProjects, setNewProjects] = useState<ProjectOption[]>([]);
  const [newCanWrite, setNewCanWrite] = useState(false);
  const [newEnabled, setNewEnabled] = useState(true);
  const [tried, setTried] = useState(false);
  const [removingRule, setRemovingRule] = useState<PermissionRuleRecord | null>(null);
  const [removingGrant, setRemovingGrant] = useState<PermissionGrantRecord | null>(null);

  if (loading) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading permissions…</div>;
  }
  if (error) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{error}</p>
        <Btn onClick={reload}>Retry</Btn>
      </div>
    );
  }

  const userOptions = grants.map((grant) => ({
    identityId: grant.identityId,
    name: grant.label ?? grant.identityId,
  }));
  const selected = userOptions.find((user) => user.identityId === userId) ?? userOptions[0];
  const grant = grants.find((entry) => entry.identityId === selected?.identityId);

  const updateRule = async (
    rule: PermissionRuleRecord,
    patch: ScopePatch<PermissionRuleRecord>,
  ) => {
    try {
      await api.patch(`/api/permissions/rules/${rule.id}`, patch);
      reload();
      return true;
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not update the group");
      return false;
    }
  };

  // The users listed are the grants' identities, so the selected one always
  // has a grant; "Add grant" creates them.
  const saveGrant = async (patch: ScopePatch<PermissionGrantRecord>) => {
    if (!grant) return false;
    try {
      await api.patch(`/api/permissions/grants/${grant.id}`, patch);
      reload();
      toast.success("Access updated");
      return true;
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not update access");
      return false;
    }
  };

  const addGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    const identityId = newIdentity.trim();
    if (!identityId) return;
    try {
      await api.post("/api/permissions/grants", {
        identityId,
        label: identityId,
        projectIds: [],
        isEnabled: true,
      });
      setUserId(identityId);
      setNewIdentity("");
      reload();
      toast.success("Grant created");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not create the grant");
    }
  };

  const addGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!newName.trim() || !newOidc.trim()) return;
    try {
      await api.post("/api/permissions/rules", {
        name: newName.trim(),
        group: newOidc.trim(),
        projectIds: newProjects.map(({ id }) => id),
        isEnabled: newEnabled,
        canWrite: newCanWrite,
      });
      toast.success(`Group "${newName.trim()}" created`);
      setNewName("");
      setNewOidc("");
      setNewProjects([]);
      setNewCanWrite(false);
      setNewEnabled(true);
      setTried(false);
      reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not create the group");
    }
  };

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div>
          <h2 className="font-semibold">Groups</h2>
          <p className="text-sm text-muted-foreground">
            Each group maps an OIDC group to the projects it can see.
          </p>
        </div>
        <div className="divide-y rounded-md border bg-card">
          {rules.map((rule) => {
            return (
              <div
                key={rule.id}
                className="grid gap-3 p-3 md:grid-cols-[16rem_minmax(0,1fr)_auto] md:items-center"
              >
                <div className="min-w-0 space-y-1">
                  <p className="font-medium">{rule.name}</p>
                  <p className="flex items-center gap-1 truncate font-mono text-[11px] text-muted-foreground">
                    <KeyRound className="h-3 w-3 shrink-0" />
                    {rule.group}
                  </p>
                </div>
                <ProjectPicker
                  label={`Add project to ${rule.name}`}
                  selected={rule.projects}
                  source={rule.id}
                  onToggle={(project, on) => updateRule(rule, toggled(project, on))}
                />
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-2 text-xs font-medium">
                    <Switch
                      aria-label={`Enabled for ${rule.name}`}
                      checked={rule.isEnabled}
                      onCheckedChange={(value) => void updateRule(rule, { isEnabled: value })}
                    />
                    Enabled
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium">
                    <Switch
                      aria-label={`Can make changes for ${rule.name}`}
                      checked={rule.canWrite}
                      onCheckedChange={(value) => void updateRule(rule, { canWrite: value })}
                    />
                    Can make changes
                  </label>
                  <Btn
                    variant="danger"
                    title="Delete group"
                    aria-label={`Delete group ${rule.name}`}
                    onClick={() => setRemovingRule(rule)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Btn>
                </div>
              </div>
            );
          })}
          {rules.length === 0 && (
            <p className="p-4 text-sm text-muted-foreground">No group rules yet.</p>
          )}
        </div>

        <form
          onSubmit={(event) => void addGroup(event)}
          noValidate
          className="space-y-3 rounded-md border bg-card p-4 shadow-[var(--glow)]"
        >
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-accent text-accent-foreground">
              <Plus className="h-4 w-4" />
            </span>
            <h3 className="text-sm font-semibold">New group</h3>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs font-medium">
              Name <span className="text-destructive">*</span>
              <input
                placeholder="e.g. Mobile team"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                aria-invalid={tried && !newName.trim()}
                className={cn(
                  inputCls,
                  "mt-1 font-normal",
                  tried && !newName.trim() && "border-destructive",
                )}
              />
              {tried && !newName.trim() && (
                <span className="block font-normal text-destructive">Name is required</span>
              )}
            </label>
            <label className="space-y-1 text-xs font-medium">
              OIDC group <span className="text-destructive">*</span>
              <input
                placeholder="e.g. acme-eng-mobile"
                value={newOidc}
                onChange={(e) => setNewOidc(e.target.value)}
                aria-invalid={tried && !newOidc.trim()}
                className={cn(
                  inputCls,
                  "mt-1 font-mono font-normal",
                  tried && !newOidc.trim() && "border-destructive",
                )}
              />
              {tried && !newOidc.trim() ? (
                <span className="block font-normal text-destructive">OIDC group is required</span>
              ) : (
                <span className="block font-normal text-muted-foreground">
                  The groups claim value from your identity provider.
                </span>
              )}
            </label>
          </div>
          <div className="space-y-1">
            <p className="text-xs font-medium">Projects</p>
            <ProjectPicker
              label="Add project to new group"
              selected={newProjects}
              onToggle={(project, on) => {
                // A create takes at most 100 projects; the group's picker adds more.
                if (on && newProjects.length >= 100) {
                  toast.error("A new group starts with at most 100 projects; add more once it exists.");
                  return;
                }
                setNewProjects((current) =>
                  on ? [...current, project] : current.filter(({ id }) => id !== project.id),
                );
              }}
            />
          </div>
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-xs font-medium">
              <Switch
                aria-label="Enabled for new group"
                checked={newEnabled}
                onCheckedChange={setNewEnabled}
              />
              Enabled
            </label>
            <label className="flex items-center gap-2 text-xs font-medium">
              <Switch
                aria-label="Can make changes for new group"
                checked={newCanWrite}
                onCheckedChange={setNewCanWrite}
              />
              Can make changes
            </label>
          </div>
          <div className="flex justify-end">
            <Btn type="submit" variant="primary">
              <Plus className="h-4 w-4" />
              Create group
            </Btn>
          </div>
        </form>
      </section>

      <section className="space-y-4 rounded-md border bg-card p-4">
        <div>
          <h2 className="font-semibold">User allow</h2>
          <p className="text-sm text-muted-foreground">
            Give one identity direct access to projects.
          </p>
        </div>
        {selected ? (
          <>
            <label className="block text-xs font-medium">
              User
              <select
                aria-label="User"
                value={selected.identityId}
                onChange={(e) => setUserId(e.target.value)}
                className={cn(inputCls, "mt-1 max-w-sm font-normal")}
              >
                {userOptions.map((user) => (
                  <option key={user.identityId} value={user.identityId}>
                    {user.name} — {user.identityId}
                  </option>
                ))}
              </select>
            </label>
            <p className="break-all font-mono text-[11px] text-muted-foreground">
              identity: {selected.identityId}
            </p>
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">Allowed projects</p>
              <ProjectPicker
                label={`Allow project for ${selected.name}`}
                selected={grant?.projects ?? []}
                source={grant?.id}
                onToggle={(project, on) => saveGrant(toggled(project, on))}
              />
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
                <Switch
                  aria-label={`Can make changes for ${selected.name}`}
                  checked={Boolean(grant?.canWrite)}
                  onCheckedChange={(value) => void saveGrant({ canWrite: value })}
                />
                Can make changes
                <span className="text-xs font-normal text-muted-foreground">
                  Applies to this grant's projects.
                </span>
              </label>
              {grant && (
                <>
                  <label className="flex items-center gap-2 text-xs font-medium">
                    <Switch
                      aria-label={`Enabled for ${selected.name}`}
                      checked={grant.isEnabled}
                      onCheckedChange={(value) => void saveGrant({ isEnabled: value })}
                    />
                    Enabled
                  </label>
                  <Btn
                    variant="danger"
                    title="Delete grant"
                    aria-label={`Delete grant for ${selected.name}`}
                    onClick={() => setRemovingGrant(grant)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Btn>
                </>
              )}
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">No grants yet.</p>
        )}
        <form
          onSubmit={(event) => void addGrant(event)}
          className="flex flex-wrap items-end gap-2 border-t pt-4"
        >
          <label className="min-w-0 flex-1 text-xs font-medium">
            Identity ID
            <input
              value={newIdentity}
              onChange={(e) => setNewIdentity(e.target.value)}
              placeholder="user@example.com"
              className={cn(inputCls, "mt-1 font-normal")}
            />
          </label>
          <Btn type="submit" variant="primary" disabled={!newIdentity.trim()}>
            <Plus className="h-4 w-4" />
            Add grant
          </Btn>
        </form>
      </section>

      <ConfirmAction
        open={!!removingRule}
        onClose={() => setRemovingRule(null)}
        title={`Delete ${removingRule?.name}?`}
        description="This removes the group rule. Identities in the group lose the access it granted."
        label="Delete group"
        danger
        onConfirm={async () => {
          if (!removingRule) return;
          try {
            await api.delete(`/api/permissions/rules/${removingRule.id}`);
            setRemovingRule(null);
            reload();
            toast.success("Group deleted");
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Could not delete group");
          }
        }}
      />
      <ConfirmAction
        open={!!removingGrant}
        onClose={() => setRemovingGrant(null)}
        title={`Delete the grant for ${removingGrant?.label ?? removingGrant?.identityId}?`}
        description="This removes the direct project access for this identity."
        label="Delete grant"
        danger
        onConfirm={async () => {
          if (!removingGrant) return;
          try {
            await api.delete(`/api/permissions/grants/${removingGrant.id}`);
            setRemovingGrant(null);
            reload();
            toast.success("Grant deleted");
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Could not delete grant");
          }
        }}
      />
    </div>
  );
}
