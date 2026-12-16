import { useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  slugify,
  validateFlagVariants,
  type ChannelType,
  type CreateFlagInput,
  type FlagType,
  type FlagValue,
  type Segment,
} from "@/lib/data";
import { originOf, platforms, type Platform } from "shared/origin";
import type { client, Data } from "@/lib/client";
import type { FlagView } from "@/lib/flag-view";
import { remainder } from "@/lib/flag-view";
import { SplitSlider, WeightInput, armColors } from "@/components/traffic-split";
import { channelFields, channelTarget, channelTypes, channelVerified } from "@/lib/channels";
import { Btn } from "@/components/ui-kit";
import { cn } from "@/lib/utils";
import { dsnLabel } from "@/lib/app-tabs";

const inputCls =
  "w-full rounded-md border bg-card px-2 py-1.5 text-sm outline-none focus:border-primary";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1 text-xs text-muted-foreground">
      {label}
      {children}
    </label>
  );
}

function Shell({
  title,
  onCancel,
  onSubmit,
  canSubmit,
  submitLabel,
  children,
}: {
  title: string;
  onCancel: () => void;
  onSubmit: () => void;
  canSubmit: boolean;
  submitLabel: string;
  children: ReactNode;
}) {
  return (
    <form
      className="panel space-y-3 p-4"
      style={{ boxShadow: "var(--glow)" }}
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) onSubmit();
      }}
    >
      <h3 className="font-semibold">{title}</h3>
      {children}
      <div className="flex justify-end gap-2">
        <Btn type="button" onClick={onCancel}>
          Cancel
        </Btn>
        <Btn type="submit" variant="primary" disabled={!canSubmit}>
          {submitLabel}
        </Btn>
      </div>
    </form>
  );
}

export interface ProjectFormInput {
  name: string;
  description: string;
}

export type ProjectFormResult = Pick<Data<typeof client.api.projects.post>, "id" | "name" | "description">;

export function ProjectForm({
  project,
  onDone,
  onCancel,
  submit,
}: {
  project?: ProjectFormResult;
  onDone: (p: ProjectFormResult) => void;
  onCancel: () => void;
  submit: (input: ProjectFormInput) => Promise<ProjectFormResult>;
}) {
  const [f, setF] = useState({
    name: project?.name ?? "",
    description: project?.description ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setError("");
    setSaving(true);
    try {
      onDone(
        await submit({
          name: f.name.trim(),
          description: f.description.trim(),
        }),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save project.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Shell
      title={project ? "Edit project" : "New project"}
      onCancel={onCancel}
      onSubmit={save}
      canSubmit={!saving && !!f.name.trim()}
      submitLabel={saving ? "Saving…" : project ? "Save project" : "Create project"}
    >
      <Field label="Name">
        <input
          autoFocus
          aria-label="Project name"
          value={f.name}
          maxLength={200}
          onChange={(e) => setF({ ...f, name: e.target.value })}
          placeholder="Payments"
          className={inputCls}
        />
      </Field>
      <Field label="Description">
        <input
          value={f.description}
          maxLength={1000}
          onChange={(e) => setF({ ...f, description: e.target.value })}
          placeholder="What ships together"
          className={inputCls}
        />
      </Field>
      {project && (
        <p className="text-xs text-muted-foreground">
          Project ID stays unchanged: <code>{project.id}</code>
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </Shell>
  );
}

export interface AppFormInput {
  name: string;
  platform: Platform;
  allowedOrigins: string[];
}

export type AppFormResult = Pick<
  Data<ReturnType<typeof client.api.projects>["apps"]["post"]>,
  "id" | "name" | "platform" | "allowedOrigins"
>;

export function AppForm({
  projectName,
  app,
  onDone,
  onCancel,
  submit,
}: {
  projectName: string;
  app?: { name: string; platform: Platform; allowedOrigins: string[] };
  onDone: (a: AppFormResult) => void;
  onCancel: () => void;
  submit: (input: AppFormInput) => Promise<AppFormResult>;
}) {
  const [f, setF] = useState<{ name: string; platform: Platform }>({
    name: app?.name ?? "",
    platform: app?.platform ?? "frontend",
  });
  const [origins, setOrigins] = useState(app?.allowedOrigins.join("\n") ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setError("");
    const lines = origins.split("\n").map((line) => line.trim()).filter(Boolean);
    const parsed = lines.map(originOf);
    const bad = lines.find((_, i) => !parsed[i]);
    if (bad) return setError(`"${bad}" is not a web address such as https://example.com`);
    setSaving(true);
    try {
      onDone(await submit({ ...f, allowedOrigins: [...new Set(parsed as string[])] }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save app.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Shell
      title={app ? "Edit app" : `New app in ${projectName}`}
      onCancel={onCancel}
      onSubmit={save}
      canSubmit={!saving && !!f.name.trim()}
      submitLabel={saving ? "Saving…" : app ? "Save app" : "Create app"}
    >
      <Field label="Name">
        <input
          autoFocus
          aria-label="App name"
          value={f.name}
          maxLength={200}
          onChange={(e) => setF({ ...f, name: e.target.value })}
          placeholder="Android Shop"
          className={inputCls}
        />
      </Field>
      {app?.platform === "frontend" && (
        <Field label="Allowed origins">
          <textarea
            aria-label="Allowed origins"
            value={origins}
            rows={3}
            onChange={(e) => setOrigins(e.target.value)}
            placeholder={"https://shop.example\nhttp://localhost:3000"}
            className={inputCls}
          />
          <span className="text-xs text-muted-foreground">
            One per line. Browsers on other sites cannot send events or evaluate flags with this
            app's key.
          </span>
        </Field>
      )}
      {!app && (
        <div className="space-y-1 text-xs text-muted-foreground">
          Platform
          <div className="flex flex-wrap gap-2" role="group" aria-label="Platform">
            {platforms.map((p) => (
              <Btn
                type="button"
                key={p}
                onClick={() => setF({ ...f, platform: p })}
                className={cn(
                  "rounded-sm border px-2 py-1 text-xs capitalize",
                  f.platform === p ? "border-primary text-primary" : "text-muted-foreground",
                )}
              >
                {p}
              </Btn>
            ))}
          </div>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {app
          ? `The platform, app ID and ${dsnLabel({ platform: f.platform })} stay unchanged.`
          : `A ${dsnLabel({ platform: f.platform })} is generated. New apps start empty, with no issues, events or alert rules.`}
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </Shell>
  );
}

export interface ChannelFormInput {
  name: string;
  type: ChannelType;
  config: Record<string, unknown>;
}

export function ChannelForm({
  onDone,
  onCancel,
  submit,
  initial,
}: {
  onDone: () => void;
  onCancel: () => void;
  submit: (input: ChannelFormInput) => Promise<unknown>;
  initial?:
    | {
        name: string;
        type: ChannelType;
        config: Record<string, unknown>;
        secretsConfigured?: string[];
      }
    | undefined;
}) {
  // Secrets the server holds but never sent: blank in the form means "keep".
  // Typing into one marks it touched, and only touched secrets are submitted.
  const [touchedSecrets, setTouchedSecrets] = useState<string[]>([]);
  const [f, setF] = useState<{
    type: ChannelType;
    name: string;
    config: Record<string, string>;
  }>(() => ({
    type: initial?.type ?? "slack",
    name: initial?.name ?? "",
    config: initial
      ? Object.fromEntries(
          channelFields[initial.type].map((field) => {
            const value = initial.config[field.key];
            return [
              field.key,
              typeof value === "string" ? value : value == null ? "" : String(value),
            ];
          }),
        )
      : {},
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const fields = channelFields[f.type];
  const keptSecrets =
    initial && f.type === initial.type
      ? (initial.secretsConfigured ?? []).filter((key) => !touchedSecrets.includes(key))
      : [];
  const complete = channelVerified(f.type, f.config, keptSecrets);
  const save = async () => {
    setError("");
    setSaving(true);
    try {
      // Non-secrets are sent as-is ("" clears a field). Untouched secrets are
      // omitted so the backend keeps the stored value; only typed secrets go.
      const config: Record<string, string> = {};
      for (const field of channelFields[f.type]) {
        const value = f.config[field.key] ?? "";
        if (field.secret && !touchedSecrets.includes(field.key)) continue;
        if (!initial && value.trim() === "") continue;
        config[field.key] = value;
      }
      await submit({ name: f.name.trim(), type: f.type, config });
      onDone();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : initial
            ? "Could not save channel."
            : "Could not add channel.",
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <Shell
      title={initial ? "Edit alert channel" : "New alert channel"}
      onCancel={onCancel}
      onSubmit={save}
      canSubmit={!saving && !!f.name.trim() && complete}
      submitLabel={
        saving ? (initial ? "Saving…" : "Adding…") : initial ? "Save changes" : "Add channel"
      }
    >
      <div className="flex flex-wrap gap-2">
        {channelTypes.map((t) => (
          <Btn
            type="button"
            key={t}
            onClick={() => {
              setTouchedSecrets([]);
              setF({ ...f, type: t, config: {} });
            }}
            className={cn(
              "rounded-sm border px-2 py-1 text-xs capitalize",
              f.type === t ? "border-primary text-primary" : "text-muted-foreground",
            )}
          >
            {t}
          </Btn>
        ))}
      </div>
      <Field label="Name">
        <input
          autoFocus
          value={f.name}
          maxLength={200}
          onChange={(e) => setF({ ...f, name: e.target.value })}
          placeholder="On-call team"
          className={inputCls}
        />
      </Field>
      {fields.map((field) => (
        <Field key={field.key} label={`${field.label}${field.optional ? " (optional)" : ""}`}>
          <input
            type={field.secret ? "password" : "text"}
            autoComplete="off"
            value={f.config[field.key] ?? ""}
            onChange={(e) => {
              if (field.secret && !touchedSecrets.includes(field.key)) {
                setTouchedSecrets([...touchedSecrets, field.key]);
              }
              setF({
                ...f,
                config: { ...f.config, [field.key]: e.target.value },
              });
            }}
            placeholder={
              field.secret && keptSecrets.includes(field.key)
                ? "Saved — type to replace, blank keeps it"
                : field.placeholder
            }
            className={cn(inputCls, "font-mono text-xs")}
          />
        </Field>
      ))}
      {initial && keptSecrets.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Secrets are saved — leave blank to keep them.
        </p>
      )}
      {complete && (
        <p className="text-xs text-muted-foreground">
          Target: <span className="font-mono">{channelTarget(f.type, f.config, keptSecrets)}</span>
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </Shell>
  );
}

function defaultForType(type: FlagType): FlagValue {
  return type === "boolean" ? false : type === "number" ? 0 : type === "json" ? {} : "";
}

function parseFlagValue(type: FlagType, raw: string): FlagValue {
  if (type === "boolean") {
    if (raw !== "true" && raw !== "false") throw new Error("Boolean values must be true or false.");
    return raw === "true";
  }
  if (type === "number") {
    if (!raw.trim() || !Number.isFinite(Number(raw)))
      throw new Error("Number values must be finite numbers.");
    return Number(raw);
  }
  if (type === "json") {
    try {
      return JSON.parse(raw) as FlagValue;
    } catch {
      throw new Error("JSON values must be valid JSON.");
    }
  }
  return raw;
}

function valueText(value: FlagValue): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

interface VariantDraft {
  id: string;
  key: string;
  value: string;
  weight: number;
}

export function EditStep({
  n,
  title,
  hint,
  action,
  children,
}: {
  n: number;
  title: string;
  hint?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="relative pl-10" aria-label={title}>
      <span className="absolute left-0 top-0 flex h-7 w-7 items-center justify-center rounded-full border border-primary/40 bg-primary/10 font-mono text-xs font-semibold text-primary">
        {n}
      </span>
      <span className="absolute bottom-0 left-[13px] top-8 w-px bg-border" aria-hidden />
      <div className="mb-2 flex min-h-7 flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
        </div>
        {action}
      </div>
      <div className="space-y-3 pb-2">{children}</div>
    </section>
  );
}

export function FlagForm({
  flag,
  segments,
  onDone,
  onCancel,
  submit,
}: {
  flag?: FlagView;
  segments: Segment[];
  onDone: () => void;
  onCancel: () => void;
  submit: (input: CreateFlagInput, flag?: FlagView) => Promise<void>;
}) {
  const [f, setF] = useState({
    key: flag?.key ?? "",
    description: flag?.description ?? "",
    type: flag?.type ?? ("boolean" as FlagType),
    defaultValue: flag ? valueText(flag.defaultValue) : "false",
    primaryMetric: flag?.primaryMetric ?? "conversion",
  });
  const [groups, setGroups] = useState<string[]>(flag?.groups ?? []);
  const [variants, setVariants] = useState<VariantDraft[]>(
    flag
      ? flag.variants.map((v) => ({
          id: crypto.randomUUID(),
          key: v.key,
          value: valueText(v.value),
          weight: v.weight,
        }))
      : [{ id: crypto.randomUUID(), key: "treatment", value: "true", weight: 50 }],
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const patchVariant = (id: string, patch: Partial<VariantDraft>) =>
    setVariants((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const changeType = (type: FlagType) => {
    const next = defaultForType(type);
    setF({ ...f, type, defaultValue: valueText(next) });
    setVariants((rows) => rows.map((row) => ({ ...row, value: valueText(next) })));
    setError("");
  };
  const def = remainder(variants.map((v) => v.weight));
  const save = async () => {
    setError("");
    try {
      const input: CreateFlagInput = {
        ...f,
        key: slugify(f.key),
        description: f.description.trim(),
        primaryMetric: f.primaryMetric.trim() || "conversion",
        defaultValue: parseFlagValue(f.type, f.defaultValue),
        groups,
        variants: variants.map((v) => ({
          key: v.key.trim(),
          value: parseFlagValue(f.type, v.value),
          weight: v.weight,
        })),
      };
      if (!input.key) throw new Error("Flag key is required.");
      const errors = validateFlagVariants(input.type, input.variants);
      if (errors.length) throw new Error(errors.join(" "));
      setSaving(true);
      await submit(input, flag);
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save flag.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="panel min-w-0 overflow-hidden"
      aria-label={flag ? `Edit ${flag.key}` : "New feature flag"}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <header className="space-y-3 border-b bg-muted/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{flag ? "Editing flag" : "New feature flag"}</h2>
          <span className="rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground">
            {flag ? flag.status : "starts as draft"}
          </span>
        </div>
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_140px]">
          <input
            autoFocus={!flag}
            disabled={!!flag}
            aria-label="Flag key"
            value={f.key}
            onChange={(e) => {
              setF({ ...f, key: e.target.value });
              setError("");
            }}
            placeholder="new-checkout"
            className={cn(inputCls, "font-mono text-base font-semibold disabled:opacity-70")}
          />
          <select
            disabled={!!flag}
            aria-label="Flag type"
            value={f.type}
            onChange={(e) => changeType(e.target.value as FlagType)}
            className={cn(inputCls, "disabled:opacity-70")}
          >
            {["boolean", "string", "number", "json"].map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>
        <input
          aria-label="Description"
          placeholder="What does this flag change?"
          value={f.description}
          onChange={(e) => setF({ ...f, description: e.target.value })}
          className={inputCls}
        />
        {flag && (
          <p className="text-[11px] text-muted-foreground">
            Key and type are locked after creation.
          </p>
        )}
      </header>

      <div className="space-y-4 p-4">
        <EditStep n={1} title="Who" hint="The flag only serves users in the groups you attach.">
          <div className="flex flex-wrap gap-2 text-xs">
            {segments.map((g) => {
              const on = groups.includes(g.id);
              return (
                <label
                  key={g.id}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5",
                    on ? "border-primary bg-primary/10 text-primary" : "bg-card",
                  )}
                >
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={on}
                    aria-label={`Attach ${g.name}`}
                    onChange={(e) =>
                      setGroups(
                        e.target.checked ? [...groups, g.id] : groups.filter((id) => id !== g.id),
                      )
                    }
                  />
                  {g.name}
                </label>
              );
            })}
          </div>
          {groups.length === 0 && (
            <p role="note" className="text-xs font-medium text-destructive">
              No groups attached — this flag serves nobody.
            </p>
          )}
        </EditStep>

        <EditStep
          n={2}
          title="What they get"
          hint="The default gets whatever the variants leave."
          action={
            <Btn
              type="button"
              onClick={() =>
                setVariants((rows) => [
                  ...rows,
                  {
                    id: crypto.randomUUID(),
                    key: `variant-${rows.length + 1}`,
                    value: valueText(defaultForType(f.type)),
                    weight: 0,
                  },
                ])
              }
            >
              <Plus className="h-3.5 w-3.5" />
              Add variant
            </Btn>
          }
        >
          <SplitSlider
            arms={variants}
            onWeights={(ws) =>
              setVariants((rows) => rows.map((r, i) => ({ ...r, weight: ws[i] ?? 0 })))
            }
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-2 rounded-lg border border-dashed p-3">
              <div className="flex items-center gap-2 text-xs">
                <i className="h-2 w-2 rounded-full bg-muted-foreground/25" />
                <span className="font-mono font-medium">default</span>
                <span className="ml-auto font-mono">Default gets {def}%</span>
              </div>
              <input
                aria-label="Default value"
                value={f.defaultValue}
                onChange={(e) => setF({ ...f, defaultValue: e.target.value })}
                className={cn(inputCls, "font-mono text-xs")}
              />
              <div className="text-[11px] text-muted-foreground">served outside variants</div>
            </div>
            {variants.map((variant, index) => {
              const others = variants.reduce((s, v) => (v.id === variant.id ? s : s + v.weight), 0);
              return (
                <div key={variant.id} className="space-y-2 rounded-lg border p-3">
                  <div className="flex items-center gap-2">
                    <i
                      className={cn(
                        "h-2 w-2 shrink-0 rounded-full",
                        armColors[index % armColors.length],
                      )}
                    />
                    <input
                      aria-label={`Variant ${index + 1} key`}
                      value={variant.key}
                      onChange={(e) => {
                        patchVariant(variant.id, { key: e.target.value });
                        setError("");
                      }}
                      className={cn(inputCls, "font-mono text-xs font-medium")}
                    />
                    <Btn
                      type="button"
                      aria-label={`Remove variant ${index + 1}`}
                      onClick={() =>
                        setVariants((rows) => rows.filter((row) => row.id !== variant.id))
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Btn>
                  </div>
                  <input
                    aria-label={`Variant ${index + 1} value`}
                    value={variant.value}
                    onChange={(e) => patchVariant(variant.id, { value: e.target.value })}
                    className={cn(inputCls, "font-mono text-xs")}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-muted-foreground">share %</span>
                    <WeightInput
                      label={`Variant ${index + 1}`}
                      weight={variant.weight}
                      max={Math.round((100 - others) * 10) / 10}
                      onChange={(weight) => patchVariant(variant.id, { weight })}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </EditStep>

        <EditStep n={3} title="Results" hint="The metric used to pick a winner.">
          <input
            aria-label="Primary metric"
            value={f.primaryMetric}
            onChange={(e) => setF({ ...f, primaryMetric: e.target.value })}
            className={cn(inputCls, "font-mono")}
          />
        </EditStep>

        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <footer className="sticky bottom-0 flex justify-end gap-2 border-t bg-card p-3">
        <Btn type="button" onClick={onCancel}>
          Cancel
        </Btn>
        <Btn type="submit" variant="primary" disabled={saving || !f.key.trim()}>
          {saving ? "Saving…" : flag ? "Save flag" : "Create draft flag"}
        </Btn>
      </footer>
    </form>
  );
}
