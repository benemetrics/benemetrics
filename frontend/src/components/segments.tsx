import { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { targetingAttributes, type Segment, type TargetingRule } from "@/lib/data";
import {
  parseTargetValues,
  targetingOperators,
  validateGroupCondition,
} from "@/lib/flag-targeting";
import { toBackendRules, toSegmentView, type BackendSegment } from "@/lib/flag-view";
import { abortable, call, client } from "@/lib/client";
import { Btn } from "./ui-kit";
import { ConfirmAction } from "./confirm-action";
import { cn } from "@/lib/utils";
import { useCursorList } from "@/hooks/use-cursor-list";

const input =
  "w-full min-w-0 rounded-md border bg-card px-2 py-1.5 text-sm outline-none focus:border-primary";

type Row = { id: string; attribute: string; operator: TargetingRule["operator"]; values: string };
type Draft = {
  id: string | null;
  name: string;
  description: string;
  match: "all" | "any";
  rows: Row[];
};

const blankRow = (): Row => ({
  id: crypto.randomUUID(),
  attribute: "user.email",
  operator: "ends with",
  values: "",
});
const toDraft = (s: Segment | null): Draft =>
  s
    ? {
        id: s.id,
        name: s.name,
        description: s.description,
        match: s.match ?? "all",
        rows: s.rules.map((r) => ({
          id: r.id,
          attribute: r.attribute,
          operator: r.operator,
          values: r.values.join(", "),
        })),
      }
    : { id: null, name: "", description: "", match: "all", rows: [blankRow()] };
const toRules = (rows: Row[]): TargetingRule[] =>
  rows.map((r) => ({
    id: r.id,
    attribute: r.attribute.trim(),
    operator: r.operator,
    values: parseTargetValues(r.values),
  }));

export function Segments({
  projectId,
  segments,
  onChange,
  onSaved,
}: {
  projectId: string;
  segments: Segment[];
  onChange: () => void;
  onSaved: (segment: BackendSegment) => void;
}) {
  const [selected, setSelected] = useState<string | "new">(segments[0]?.id ?? "new");
  const [draft, setDraft] = useState<Draft>(() =>
    toDraft(selected === "new" ? null : (segments.find((s) => s.id === selected) ?? null)),
  );
  const [removing, setRemoving] = useState<Segment | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmEveryone, setConfirmEveryone] = useState(false);

  const pick = (id: string | "new") => {
    setSelected(id);
    setDraft(toDraft(id === "new" ? null : (segments.find((s) => s.id === id) ?? null)));
    setShowErrors(false);
  };

  const save = async () => {
    const rules = toRules(draft.rows);
    const problem = !draft.name.trim()
      ? "Give the group a name."
      : rules.map(validateGroupCondition).find(Boolean);
    if (problem) {
      setShowErrors(true);
      toast.error(problem);
      return;
    }
    // Zero conditions match everyone. That is valid but irreversible by
    // accident, so it needs an explicit confirm instead of a silent save.
    if (rules.length === 0) {
      setConfirmEveryone(true);
      return;
    }
    await doSave();
  };

  const doSave = async () => {
    const rules = toRules(draft.rows);
    setSaving(true);
    try {
      const body = {
        name: draft.name.trim(),
        description: draft.description.trim(),
        match: draft.match,
        rules: toBackendRules(rules),
      };
      if (draft.id) {
        const updated = await call(
          client.api
            .projects({ projectId })
            ["feature-flags"].segments({ id: draft.id })
            .patch(body),
        );
        onSaved(updated);
        setDraft(toDraft(toSegmentView(updated)));
      } else {
        const created = await call(
          client.api.projects({ projectId })["feature-flags"].segments.post(body),
        );
        onChange();
        setSelected(created.id);
        setDraft(toDraft(toSegmentView(created)));
        setShowErrors(false);
      }
      toast.success(`Saved ${draft.name.trim()}`);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Cannot save user group");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3" aria-label="User groups editor">
      <div>
        <h2 className="font-semibold">User groups</h2>
        <p className="text-xs text-muted-foreground">
          Groups define who matches. Flags attach to groups; a flag with no groups serves nobody.
        </p>
      </div>
      <div className="grid gap-3 md:grid-cols-[220px_minmax(0,1fr)]">
        <nav className="panel h-fit divide-y overflow-hidden" aria-label="User groups">
          {segments.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => pick(s.id)}
              aria-current={selected === s.id}
              className={cn(
                "block w-full px-3 py-2 text-left text-sm hover:bg-muted/50",
                selected === s.id && "bg-primary/10",
              )}
            >
              <span className="font-medium">{s.name}</span>
              <span className="text-[11px] text-muted-foreground">
                {s.rules.length === 0 ? "everyone" : `${s.rules.length} conditions`} · {s.flagCount}{" "}
                flags
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => pick("new")}
            className={cn(
              "flex w-full items-center gap-2 px-3 py-2 text-sm text-primary hover:bg-muted/50",
              selected === "new" && "bg-primary/10",
            )}
          >
            <Plus className="h-4 w-4" /> New user group
          </button>
        </nav>

        <GroupEditor
          key={String(selected)}
          projectId={projectId}
          draft={draft}
          setDraft={setDraft}
          showErrors={showErrors}
          usedBy={segments.find((s) => s.id === draft.id)?.flagCount ?? 0}
          saving={saving}
          onCancel={() => pick(selected)}
          onDelete={
            draft.id
              ? () => {
                  const existing = segments.find((s) => s.id === draft.id) ?? null;
                  if (existing) setRemoving(existing);
                }
              : undefined
          }
          onSave={() => void save()}
        />
      </div>
      <ConfirmAction
        open={confirmEveryone}
        onClose={() => setConfirmEveryone(false)}
        title={`Match everyone with “${draft.name.trim() || "this group"}”?`}
        description="No conditions means every user matches this group. Any flag using it will serve its variants to everyone."
        label="Save group"
        onConfirm={() => {
          setConfirmEveryone(false);
          void doSave();
        }}
      />
      <ConfirmAction
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`Delete ${removing?.name}?`}
        description="Delete removes the group from all flags; affected flags serve fewer users. Nothing falls back to everyone."
        label="Delete user group"
        danger
        onConfirm={async () => {
          if (!removing) return;
          try {
            await call(
              client.api
                .projects({ projectId })
                ["feature-flags"].segments({ id: removing.id })
                .delete(),
            );
            setRemoving(null);
            onChange();
            toast.success("User group deleted");
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Cannot delete user group");
          }
        }}
      />
    </section>
  );
}

function UsedBy({
  count,
  projectId,
  segmentId,
}: {
  count: number;
  projectId: string;
  segmentId: string;
}) {
  const flags = useCursorList(
    (page, signal) =>
      call(
        client.api
          .projects({ projectId })
          ["feature-flags"].segments({ id: segmentId })
          .flags.get({ query: page, ...abortable(signal) }),
      ),
    [projectId, segmentId],
    (flag) => flag.id,
    20,
  );
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>Used by {count === 0 ? "no flags yet" : count === 1 ? "1 flag" : `${count} flags`}</p>
      {flags.rows.length > 0 && (
        <p className="break-words font-mono">{flags.rows.map((flag) => flag.key).join(", ")}</p>
      )}
      {flags.loading && <p>Loading flags…</p>}
      {flags.error && (
        <p role="alert">
          Could not load flags.{" "}
          <button type="button" className="underline" onClick={flags.reload}>
            Retry
          </button>
        </p>
      )}
      {flags.hasMore && (
        <Btn type="button" disabled={flags.loadingMore} onClick={() => void flags.loadMore()}>
          {flags.loadingMore ? "Loading…" : "Load more flags"}
        </Btn>
      )}
    </div>
  );
}

function GroupEditor({
  projectId,
  draft,
  setDraft,
  showErrors,
  usedBy,
  saving,
  onSave,
  onCancel,
  onDelete,
}: {
  projectId: string;
  draft: Draft;
  setDraft: (d: Draft) => void;
  showErrors: boolean;
  usedBy: number;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
  onDelete?: (() => void) | undefined;
}) {
  const rules = toRules(draft.rows);
  const patch = (id: string, p: Partial<Row>) =>
    setDraft({ ...draft, rows: draft.rows.map((r) => (r.id === id ? { ...r, ...p } : r)) });

  return (
    <form
      className="panel min-w-0 space-y-4 p-4"
      aria-label={draft.id ? `Edit user group ${draft.name}` : "New user group"}
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <input
          aria-label="User group name"
          placeholder="Beta testers"
          className={cn(input, "font-semibold")}
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
        <input
          aria-label="Description"
          placeholder="Who is this group for?"
          className={input}
          value={draft.description}
          onChange={(e) => setDraft({ ...draft, description: e.target.value })}
        />
      </div>

      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          A user is in this group when they match
          <span
            role="radiogroup"
            aria-label="Match mode"
            className="inline-flex rounded-md border p-0.5 text-xs"
          >
            {(["all", "any"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={draft.match === m}
                onClick={() => setDraft({ ...draft, match: m })}
                title={
                  m === "all" ? "Every condition must match" : "One matching condition is enough"
                }
                className={cn(
                  "rounded px-2 py-0.5",
                  draft.match === m
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground",
                )}
              >
                {m}
              </button>
            ))}
          </span>
          of these:
        </p>
        <datalist id="group-attrs">
          {targetingAttributes.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
        {draft.rows.map((r, i) => {
          const err = showErrors ? validateGroupCondition(rules[i]!) : null;
          return (
            <div key={r.id} className="space-y-1">
              <div className="flex items-center gap-1.5">
                <span className="w-8 shrink-0 text-right text-[11px] uppercase text-muted-foreground">
                  {i === 0 ? "if" : draft.match === "all" ? "and" : "or"}
                </span>
                <div className="grid min-w-0 flex-1 gap-1.5 sm:grid-cols-[minmax(0,1fr)_150px_minmax(0,1.3fr)]">
                  <input
                    aria-label={`Attribute ${i + 1}`}
                    list="group-attrs"
                    className={cn(input, "font-mono text-xs")}
                    value={r.attribute}
                    onChange={(e) => patch(r.id, { attribute: e.target.value })}
                  />
                  <select
                    aria-label={`Operator ${i + 1}`}
                    className={input}
                    value={r.operator}
                    onChange={(e) => patch(r.id, { operator: e.target.value as Row["operator"] })}
                  >
                    {targetingOperators.map((o) => (
                      <option key={o}>{o}</option>
                    ))}
                  </select>
                  <input
                    aria-label={`Values ${i + 1}`}
                    placeholder="a, b, c"
                    className={input}
                    value={r.values}
                    onChange={(e) => patch(r.id, { values: e.target.value })}
                  />
                </div>
                <button
                  type="button"
                  aria-label={`Remove condition ${i + 1}`}
                  className="rounded p-1 text-muted-foreground hover:text-destructive"
                  onClick={() =>
                    setDraft({ ...draft, rows: draft.rows.filter((x) => x.id !== r.id) })
                  }
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {err && (
                <p role="alert" className="pl-10 text-[11px] text-destructive">
                  {err}
                </p>
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="ml-10 flex items-center gap-1 text-xs text-primary"
          onClick={() => setDraft({ ...draft, rows: [...draft.rows, blankRow()] })}
        >
          <Plus className="h-3.5 w-3.5" /> Add condition
        </button>
      </div>

      <div className="space-y-1 rounded-lg border bg-muted/20 p-3 text-xs">
        {draft.id ? (
          <UsedBy
            key={`${draft.id}:${usedBy}`}
            count={usedBy}
            projectId={projectId}
            segmentId={draft.id}
          />
        ) : (
          <p className="text-muted-foreground">Used by no flags yet</p>
        )}
        {usedBy > 0 && (
          <p className="text-muted-foreground">Saving changes who sees these flags right away.</p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <Btn type="submit" variant="primary" disabled={saving}>
          {saving ? "Saving…" : draft.id ? "Save changes" : "Create group"}
        </Btn>
        <Btn type="button" onClick={onCancel}>
          Reset
        </Btn>
        {onDelete && (
          <Btn
            type="button"
            variant="danger"
            className="ml-auto"
            onClick={onDelete}
            aria-label={`Delete user group ${draft.name}`}
          >
            <Trash2 className="h-4 w-4" /> Delete
          </Btn>
        )}
      </div>
    </form>
  );
}
