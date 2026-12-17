import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, FolderKanban, KeyRound, Loader2, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Btn } from "@/components/ui-kit";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { ConfirmAction } from "@/components/confirm-action";
import { call, client } from "@/lib/client";
import { cn } from "@/lib/utils";
import {
  fresher,
  useGrantSearch,
  useLinkedProjects,
  type ScopeKind,
  useProjectSearch,
  useRules,
  type PermissionGrantRecord,
  type PermissionRuleRecord,
  type ProjectOption,
} from "@/hooks/use-permissions";

/** A rule or grant write: the projects it adds and removes, not the whole list. */
type ScopePatch = {
  isEnabled?: boolean;
  canWrite?: boolean;
  addProjectIds?: string[];
  removeProjectIds?: string[];
};

const toggled = (project: ProjectOption, on: boolean) =>
  on ? { addProjectIds: [project.id] } : { removeProjectIds: [project.id] };

/**
 * Waits for a rule's or grant's `write`, then reloads its row for `onSaved`:
 * the count and first projects change with its links. False when not saved.
 */
async function saveRow<T>(
  write: Promise<unknown>,
  reload: () => Promise<T>,
  onSaved: (fresh: T) => void,
  failure: string,
) {
  try {
    await write;
  } catch (cause) {
    toast.error(cause instanceof Error ? cause.message : failure);
    return false;
  }
  try {
    onSaved(await reload());
  } catch {
    toast.error("Saved, but the row could not be reloaded.");
  }
  return true;
}

function ProjectChip({
  name,
  busy,
  onRemove,
}: {
  name: string;
  busy?: boolean;
  onRemove?: () => void;
}) {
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
          disabled={busy}
          onClick={onRemove}
          className="flex h-4 w-4 items-center justify-center rounded-full hover:bg-destructive/15 hover:text-destructive disabled:pointer-events-none"
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />}
        </button>
      )}
    </span>
  );
}

type Toggle = (project: ProjectOption, on: boolean) => void | Promise<boolean | void>;

/**
 * A rule's or grant's projects: chips for the ones `selected` names (a
 * saved row's first 8), "+N more" up to `count`, and a picker with two
 * tabs: All (search every project; with a `source`, the linked ones come
 * ticked) and Linked (every link of the `source`, a page at a time). A
 * project's chip and rows are locked while its save runs, so two quick
 * clicks cannot reach the server out of order.
 */
function ProjectPicker({
  selected,
  count,
  source,
  kind,
  onToggle,
  label,
}: {
  selected: ProjectOption[];
  count?: number;
  /** The rule or grant being edited, whose links the search marks. */
  source?: string | undefined;
  /** What `source` is; without both there is no Linked tab. */
  kind?: ScopeKind | undefined;
  /** Resolves false when the change was not saved. */
  onToggle: Toggle;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"all" | "linked">("all");
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const more = (count ?? selected.length) - selected.length;

  const toggle = async (project: ProjectOption, on: boolean) => {
    setPending((ids) => new Set(ids).add(project.id));
    try {
      return await onToggle(project, on);
    } finally {
      setPending((ids) => {
        const next = new Set(ids);
        next.delete(project.id);
        return next;
      });
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {selected.map((project) => (
        <ProjectChip
          key={project.id}
          name={project.name}
          busy={pending.has(project.id)}
          onRemove={() => void toggle(project, false)}
        />
      ))}
      <Popover open={open} onOpenChange={setOpen}>
        {more > 0 && kind && source && (
          <button
            type="button"
            onClick={() => {
              setTab("linked");
              setOpen(true);
            }}
            className="rounded-full px-1.5 py-1 text-xs font-medium text-primary hover:underline"
          >
            +{more} more
          </button>
        )}
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            onClick={() => setTab("all")}
            className="inline-flex items-center gap-1 rounded-full border border-dashed px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-primary"
          >
            <Plus className="h-3 w-3" />
            {selected.length ? "Add" : "Add project"}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-1">
          {kind && source && (
            <div role="tablist" className="mb-1 flex gap-1 border-b pb-1">
              {(
                [
                  ["all", "All"],
                  ["linked", `Linked (${count ?? selected.length})`],
                ] as const
              ).map(([value, name]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  onClick={() => setTab(value)}
                  className={cn(
                    "rounded-sm px-2 py-1 text-xs font-medium",
                    tab === value ? "bg-muted text-foreground" : "text-muted-foreground",
                  )}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          {tab === "linked" && kind && source ? (
            <LinkedProjects kind={kind} id={source} pending={pending} toggle={toggle} />
          ) : (
            <ProjectSearch selected={selected} source={source} pending={pending} toggle={toggle} />
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * The picker's All tab: searches as the admin types (by name prefix; empty
 * lists every project). It mounts with the open popover, so a closed
 * picker asks nothing.
 */
function ProjectSearch({
  selected,
  source,
  pending,
  toggle,
}: {
  selected: ProjectOption[];
  source?: string | undefined;
  pending: ReadonlySet<string>;
  toggle: Toggle;
}) {
  const [query, setQuery] = useState("");
  const list = useProjectSearch(query.trim(), source);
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
      <PickerRows
        list={list}
        selected={selected}
        pending={pending}
        toggle={toggle}
        empty="No projects match"
      />
    </>
  );
}

/**
 * The picker's Linked tab: every linked project, oldest project first.
 * Unticking one removes the link and keeps the row, so a misclick can be
 * ticked back. No name filter: the All tab's search marks the links.
 */
function LinkedProjects({
  kind,
  id,
  pending,
  toggle,
}: {
  kind: ScopeKind;
  id: string;
  pending: ReadonlySet<string>;
  toggle: Toggle;
}) {
  const list = useLinkedProjects(kind, id);
  return (
    <>
      <p className="px-2 pb-1 text-[11px] text-muted-foreground">
        Oldest project first. Search in All to find one by name.
      </p>
      <PickerRows list={list} selected={[]} pending={pending} toggle={toggle} empty="No projects linked" />
    </>
  );
}

/**
 * A picker list's rows, loading the next page when its end scrolls into
 * view. A row the server marked (`linked`) is ticked at once and unticked
 * again if the save fails; without a mark the tick is `selected`.
 */
function PickerRows({
  list: { data, error, loadMore, mutate },
  selected,
  pending,
  toggle,
  empty,
}: {
  list: ReturnType<typeof useProjectSearch>;
  selected: ProjectOption[];
  pending: ReadonlySet<string>;
  toggle: Toggle;
  empty: string;
}) {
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
    <div className="max-h-64 overflow-y-auto">
      {data?.projects.map((project) => {
        const on = project.linked ?? selected.some(({ id }) => id === project.id);
        const busy = pending.has(project.id);
        return (
          <button
            key={project.id}
            type="button"
            role="menuitemcheckbox"
            aria-checked={on}
            disabled={busy}
            onClick={async () => {
              if (project.linked === undefined) return void toggle(project, !on);
              const mark = (linked: boolean) =>
                mutate((current) => ({
                  ...current,
                  projects: current.projects.map((row) =>
                    row.id === project.id ? { ...row, linked } : row,
                  ),
                }));
              mark(!on);
              if ((await toggle(project, !on)) === false) mark(on);
            }}
            className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-70"
          >
            <span
              className={cn(
                "flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border",
                on ? "border-primary bg-primary text-primary-foreground" : "border-input",
              )}
            >
              {busy ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                on && <Check className="h-3 w-3" />
              )}
            </span>
            <span className="truncate">{project.name}</span>
          </button>
        );
      })}
      {data?.projects.length === 0 && (
        <p className="px-2 py-1.5 text-xs text-muted-foreground">{empty}</p>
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
  );
}

/**
 * A switch that saves itself: it shows the new value and stays locked
 * until the save (and its row's reload) answers, so a quick second click
 * cannot overtake the first.
 */
function ScopeSwitch({
  label,
  checked,
  onSave,
  children,
  className,
}: {
  label: string;
  checked: boolean;
  onSave: (value: boolean) => Promise<boolean>;
  children: ReactNode;
  className?: string;
}) {
  const [saving, setSaving] = useState<boolean>();
  return (
    <label className={cn("flex items-center gap-2 text-xs font-medium", className)}>
      <Switch
        aria-label={label}
        checked={saving ?? checked}
        disabled={saving !== undefined}
        onCheckedChange={async (value) => {
          setSaving(value);
          await onSave(value);
          setSaving(undefined);
        }}
      />
      {children}
      {saving !== undefined && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
    </label>
  );
}

const inputCls =
  "w-full rounded-md border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";

function RuleRow({
  rule,
  onSaved,
  onRemove,
}: {
  rule: PermissionRuleRecord;
  onSaved: (fresh: PermissionRuleRecord) => void;
  onRemove: () => void;
}) {
  const row = client.api.permissions.rules({ id: rule.id });
  const save = (patch: ScopePatch) =>
    saveRow(call(row.patch(patch)), () => call(row.get()), onSaved, "Could not update the group");
  return (
    <div className="grid gap-3 p-3 md:grid-cols-[16rem_minmax(0,1fr)_auto] md:items-center">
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
        count={rule.projectCount}
        source={rule.id}
        kind="rules"
        onToggle={(project, on) => save(toggled(project, on))}
      />
      <div className="flex flex-wrap items-center gap-3">
        <ScopeSwitch
          label={`Enabled for ${rule.name}`}
          checked={rule.isEnabled}
          onSave={(value) => save({ isEnabled: value })}
        >
          Enabled
        </ScopeSwitch>
        <ScopeSwitch
          label={`Can make changes for ${rule.name}`}
          checked={rule.canWrite}
          onSave={(value) => save({ canWrite: value })}
        >
          Can make changes
        </ScopeSwitch>
        <Btn
          variant="danger"
          title="Delete group"
          aria-label={`Delete group ${rule.name}`}
          onClick={onRemove}
        >
          <Trash2 className="h-4 w-4" />
        </Btn>
      </div>
    </div>
  );
}

export default function PermissionsPage() {
  const { data, error, loading, reload, loadMore, mutate } = useRules();
  const [newName, setNewName] = useState("");
  const [newOidc, setNewOidc] = useState("");
  const [newProjects, setNewProjects] = useState<ProjectOption[]>([]);
  const [newCanWrite, setNewCanWrite] = useState(false);
  const [newEnabled, setNewEnabled] = useState(true);
  const [tried, setTried] = useState(false);
  const [removingRule, setRemovingRule] = useState<PermissionRuleRecord | null>(null);

  const saved = (fresh: PermissionRuleRecord) =>
    mutate((current) => ({ ...current, rules: current.rules.map((rule) => fresher(rule, fresh)) }));

  const addGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!newName.trim() || !newOidc.trim()) return;
    let id: string;
    try {
      ({ id } = await call(
        client.api.permissions.rules.post({
          name: newName.trim(),
          group: newOidc.trim(),
          projectIds: newProjects.map(({ id }) => id),
          isEnabled: newEnabled,
          canWrite: newCanWrite,
        }),
      ));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not create the group");
      return;
    }
    toast.success(`Group "${newName.trim()}" created`);
    setNewName("");
    setNewOidc("");
    setNewProjects([]);
    setNewCanWrite(false);
    setNewEnabled(true);
    setTried(false);
    // Newest first: the new group heads the list (or the list reloads).
    call(client.api.permissions.rules({ id }).get())
      .then((created) => mutate((current) => ({ ...current, rules: [created, ...current.rules] })))
      .catch(reload);
  };

  return (
    <div className="space-y-6">
      <title>Permissions — benemetrics</title>
      <section className="space-y-3">
        <div>
          <h2 className="font-semibold">Groups</h2>
          <p className="text-sm text-muted-foreground">
            Each group maps an OIDC group to the projects it can see.
          </p>
        </div>
        {loading && !data ? (
          <div className="panel p-6 text-sm text-muted-foreground">Loading groups…</div>
        ) : error ? (
          <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
            <p>{error}</p>
            <Btn onClick={reload}>Retry</Btn>
          </div>
        ) : (
          <div className="divide-y rounded-md border bg-card">
            {data?.rules.map((rule) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                onSaved={saved}
                onRemove={() => setRemovingRule(rule)}
              />
            ))}
            {data?.rules.length === 0 && (
              <p className="p-4 text-sm text-muted-foreground">No group rules yet.</p>
            )}
            {data?.more && (
              <div className="flex justify-center p-2">
                <Btn
                  onClick={() =>
                    void loadMore().catch(() => toast.error("Failed to load more groups."))
                  }
                >
                  Load more groups
                </Btn>
              </div>
            )}
          </div>
        )}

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

      <GrantsSection />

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
            await call(client.api.permissions.rules({ id: removingRule.id }).delete());
            mutate((current) => ({
              ...current,
              rules: current.rules.filter(({ id }) => id !== removingRule.id),
            }));
            setRemovingRule(null);
            toast.success("Group deleted");
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Could not delete group");
          }
        }}
      />
    </div>
  );
}

/**
 * Direct access per identity: the admin finds a user by identity prefix
 * (a page at a time) and edits the one picked.
 */
function GrantsSection() {
  const [query, setQuery] = useState("");
  const { data, error, loadMore, mutate } = useGrantSearch(query.trim());
  const [grant, setGrant] = useState<PermissionGrantRecord | null>(null);
  const [newIdentity, setNewIdentity] = useState("");
  const [removing, setRemoving] = useState<PermissionGrantRecord | null>(null);

  const saved = (fresh: PermissionGrantRecord) => {
    setGrant((current) => current && fresher(current, fresh));
    mutate((current) => ({ ...current, grants: current.grants.map((row) => fresher(row, fresh)) }));
  };
  const save = async (patch: ScopePatch) => {
    if (!grant) return false;
    const row = client.api.permissions.grants({ id: grant.id });
    const ok = await saveRow(
      call(row.patch(patch)),
      () => call(row.get()),
      saved,
      "Could not update access",
    );
    if (ok) toast.success("Access updated");
    return ok;
  };
  const name = grant ? (grant.label ?? grant.identityId) : "";

  const addGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    const identityId = newIdentity.trim();
    if (!identityId) return;
    let id: string;
    try {
      ({ id } = await call(
        client.api.permissions.grants.post({
          identityId,
          label: identityId,
          projectIds: [],
          isEnabled: true,
        }),
      ));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not create the grant");
      return;
    }
    toast.success("Grant created");
    setNewIdentity("");
    // The search shows the new user; it opens once its row loads.
    setQuery(identityId);
    call(client.api.permissions.grants({ id }).get())
      .then(setGrant)
      .catch(() => toast.error("Created, but the user could not be loaded."));
  };

  return (
    <section className="space-y-4 rounded-md border bg-card p-4">
      <div>
        <h2 className="font-semibold">User allow</h2>
        <p className="text-sm text-muted-foreground">Give one identity direct access to projects.</p>
      </div>
      <div className="max-w-sm space-y-1">
        <input
          aria-label="Search users"
          placeholder="Search users by identity"
          value={query}
          maxLength={200}
          onChange={(e) => setQuery(e.target.value)}
          className={inputCls}
        />
        <div className="max-h-48 overflow-y-auto rounded-md border">
          {data?.grants.map((row) => (
            <button
              key={row.id}
              type="button"
              aria-pressed={row.id === grant?.id}
              onClick={() => setGrant(row)}
              className={cn(
                "flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-sm hover:bg-muted",
                row.id === grant?.id && "bg-muted font-medium",
              )}
            >
              <span className="min-w-0 truncate">
                {row.label ?? row.identityId}
                {row.label && row.label !== row.identityId && (
                  <span className="ml-1 font-mono text-[11px] text-muted-foreground">
                    {row.identityId}
                  </span>
                )}
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {row.projectCount} projects
              </span>
            </button>
          ))}
          {data?.grants.length === 0 && (
            <p className="px-2.5 py-1.5 text-xs text-muted-foreground">No users match</p>
          )}
          {error && (
            <p role="alert" className="px-2.5 py-1.5 text-xs text-destructive">
              {error}
            </p>
          )}
          {data?.more && (
            <div className="flex justify-center py-1">
              <Btn
                onClick={() =>
                  void loadMore().catch(() => toast.error("Failed to load more users."))
                }
              >
                More
              </Btn>
            </div>
          )}
        </div>
      </div>
      {grant ? (
        <div className="space-y-3 border-t pt-4">
          <p className="break-all font-mono text-[11px] text-muted-foreground">
            identity: {grant.identityId}
          </p>
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Allowed projects</p>
            <ProjectPicker
              key={grant.id}
              label={`Allow project for ${name}`}
              selected={grant.projects}
              count={grant.projectCount}
              source={grant.id}
              kind="grants"
              onToggle={(project, on) => save(toggled(project, on))}
            />
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <ScopeSwitch
              key={`${grant.id}-write`}
              label={`Can make changes for ${name}`}
              checked={grant.canWrite}
              onSave={(value) => save({ canWrite: value })}
              className="flex-wrap text-sm"
            >
              Can make changes
              <span className="text-xs font-normal text-muted-foreground">
                Applies to this grant's projects.
              </span>
            </ScopeSwitch>
            <ScopeSwitch
              key={`${grant.id}-enabled`}
              label={`Enabled for ${name}`}
              checked={grant.isEnabled}
              onSave={(value) => save({ isEnabled: value })}
            >
              Enabled
            </ScopeSwitch>
            <Btn
              variant="danger"
              title="Delete grant"
              aria-label={`Delete grant for ${name}`}
              onClick={() => setRemoving(grant)}
            >
              <Trash2 className="h-4 w-4" />
            </Btn>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Pick a user to edit their access.</p>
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
      <ConfirmAction
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`Delete the grant for ${removing?.label ?? removing?.identityId}?`}
        description="This removes the direct project access for this identity."
        label="Delete grant"
        danger
        onConfirm={async () => {
          if (!removing) return;
          try {
            await call(client.api.permissions.grants({ id: removing.id }).delete());
            mutate((current) => ({
              ...current,
              grants: current.grants.filter(({ id }) => id !== removing.id),
            }));
            setGrant(null);
            setRemoving(null);
            toast.success("Grant deleted");
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Could not delete grant");
          }
        }}
      />
    </section>
  );
}
