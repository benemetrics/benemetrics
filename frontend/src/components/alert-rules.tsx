import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { timeAgoReal } from "@/lib/time";
import { alertMetrics } from "@/lib/alerts";
import type { AlertMetric } from "@/lib/data";
import { api } from "@/lib/api";
import {
  useAlertRules,
  useMeasurements,
  type BackendAlertRule,
  type BackendAlertOperator,
  type BackendAlertTrigger,
} from "@/hooks/use-alerts";
import { useProjectChannels } from "@/hooks/use-channels";
import { Btn, Pill, Toggle } from "./ui-kit";
import { ConfirmAction } from "./confirm-action";

const input =
  "w-full min-w-0 rounded-md border bg-card px-2 py-2 text-sm outline-none focus:border-primary";

const WINDOWS: Array<{ label: string; seconds: number }> = [
  { label: "1m", seconds: 60 },
  { label: "5m", seconds: 300 },
  { label: "15m", seconds: 900 },
  { label: "1h", seconds: 3600 },
  { label: "24h", seconds: 86400 },
];

const TRIGGERS: Array<{ value: BackendAlertTrigger; label: string }> = [
  { value: "threshold", label: "threshold" },
  { value: "new_issue", label: "new issue" },
  { value: "regression", label: "regression" },
];

const MEASUREMENTS = [
  { value: "duration", label: "Transaction duration" },
  { value: "lcp", label: "Largest Contentful Paint" },
  { value: "fcp", label: "First Contentful Paint" },
  { value: "ttfb", label: "Time to First Byte" },
  { value: "inp", label: "Interaction to Next Paint" },
];

function windowLabel(seconds: number | null): string {
  if (seconds === null) return "—";
  return WINDOWS.find((entry) => entry.seconds === seconds)?.label ?? `${seconds}s`;
}

interface RuleDraft {
  id?: string;
  name: string;
  trigger: BackendAlertTrigger;
  metric: AlertMetric;
  operator: BackendAlertOperator;
  threshold: number;
  windowSeconds: number;
  channelIds: string[];
  measurement: string;
  percentile: number;
}

function draftFor(rule: BackendAlertRule): RuleDraft {
  return {
    id: rule.id,
    name: rule.name,
    trigger: rule.trigger,
    metric: rule.metric ?? "error_count",
    operator: rule.operator ?? "gt",
    threshold: rule.threshold ?? 0,
    windowSeconds: rule.windowSeconds ?? 300,
    channelIds: rule.channels.map(({ id }) => id),
    measurement: rule.measurement ?? "",
    percentile: rule.percentile ?? 95,
  };
}

function emptyDraft(): RuleDraft {
  return {
    name: "",
    trigger: "threshold",
    metric: "error_count",
    operator: "gt",
    threshold: 100,
    windowSeconds: 300,
    channelIds: [],
    measurement: "duration",
    percentile: 95,
  };
}

export function AlertRules({
  appId,
  projectId,
  canWrite,
}: {
  appId: string;
  projectId: string;
  canWrite: boolean;
}) {
  const { data, error: loadError, loading, reload, loadMore, mutate } = useAlertRules(appId);
  const rules = data?.rules;
  // The delivery picker's channels, a page at a time; a rule row names its
  // own, so the page never needs them all.
  const projectChannels = useProjectChannels(projectId);
  const channels = projectChannels.data?.channels ?? [];
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const latency = draft?.trigger === "threshold" && draft.metric === "latency";
  // Suggested as the admin types, only while a latency rule is edited.
  const emittedMeasurements = useMeasurements(appId, draft?.measurement.trim() ?? "", latency);
  const measurementOptions = [
    ...MEASUREMENTS,
    ...emittedMeasurements
      .filter((name) => !MEASUREMENTS.some((known) => known.value === name))
      .map((name) => ({ value: name, label: name })),
  ];
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<BackendAlertRule | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);

  const noChannels = projectChannels.data?.channels.length === 0;

  const save = async () => {
    if (!draft) return;
    setError("");
    setSaving(true);
    const base = {
      name: draft.name.trim(),
      trigger: draft.trigger,
      channelIds: draft.channelIds,
    };
    const body: Record<string, unknown> =
      draft.trigger === "threshold"
        ? {
            ...base,
            metric: draft.metric,
            operator: draft.operator,
            threshold: draft.threshold,
            windowSeconds: draft.windowSeconds,
            ...(latency
              ? {
                  measurement: draft.measurement.trim(),
                  percentile: draft.percentile,
                }
              : {}),
          }
        : base;
    try {
      // The answer is the saved rule: it replaces its row, or heads the
      // list (newest first), without reloading every page.
      if (draft.id) {
        const saved = await api.patch<BackendAlertRule>(
          `/api/apps/${appId}/rules/${draft.id}`,
          body,
        );
        replace(saved);
        toast.success("Alert rule saved");
      } else {
        const created = await api.post<BackendAlertRule>(`/api/apps/${appId}/rules`, body);
        mutate((current) => ({ ...current, rules: [created, ...current.rules] }));
        toast.success("Alert rule created");
      }
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Cannot save rule");
    } finally {
      setSaving(false);
    }
  };

  const replace = (saved: BackendAlertRule) =>
    mutate((current) => ({
      ...current,
      rules: current.rules.map((rule) => (rule.id === saved.id ? saved : rule)),
    }));

  const toggle = async (rule: BackendAlertRule, enabled: boolean) => {
    setToggling(rule.id);
    try {
      replace(
        await api.patch<BackendAlertRule>(`/api/apps/${appId}/rules/${rule.id}`, {
          isEnabled: enabled,
        }),
      );
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not update the rule");
    } finally {
      setToggling(null);
    }
  };

  return (
    <section className="min-w-0 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Alert Rules</h2>
        {canWrite && (
          <Btn
            variant="primary"
            onClick={() => {
              setError("");
              setDraft(emptyDraft());
            }}
          >
            <Plus className="h-4 w-4" />
            New rule
          </Btn>
        )}
      </div>

      {noChannels && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          No alert channels are configured for this project. Rules cannot deliver until a channel is
          added.
        </p>
      )}

      {draft && (
        <form
          className="space-y-3 border-y py-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="block text-xs">
            Rule name
            <input
              autoFocus
              aria-label="Rule name"
              className={input}
              value={draft.name}
              maxLength={200}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs">
              Trigger
              <select
                aria-label="Trigger"
                className={input}
                value={draft.trigger}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    trigger: e.target.value as BackendAlertTrigger,
                  })
                }
              >
                {TRIGGERS.map((trigger) => (
                  <option key={trigger.value} value={trigger.value}>
                    {trigger.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {draft.trigger === "threshold" && (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="text-xs">
                Metric
                <select
                  aria-label="Metric"
                  className={input}
                  value={draft.metric}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      metric: e.target.value as AlertMetric,
                      measurement:
                        e.target.value === "latency" ? draft.measurement || "duration" : "",
                    })
                  }
                >
                  {alertMetrics.map((metric) => (
                    <option key={metric}>{metric}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                Operator
                <select
                  aria-label="Operator"
                  className={input}
                  value={draft.operator}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      operator: e.target.value as BackendAlertOperator,
                    })
                  }
                >
                  <option value="gt">{">"}</option>
                  <option value="lt">{"<"}</option>
                </select>
              </label>
              <label className="text-xs">
                Threshold{latency ? " (ms)" : ""}
                <input
                  aria-label={latency ? "Threshold (ms)" : "Threshold"}
                  type="number"
                  min={0}
                  className={input}
                  value={draft.threshold}
                  onChange={(e) => setDraft({ ...draft, threshold: Number(e.target.value) })}
                />
              </label>
              <label className="text-xs">
                Window
                <select
                  aria-label="Window"
                  className={input}
                  value={draft.windowSeconds}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      windowSeconds: Number(e.target.value),
                    })
                  }
                >
                  {WINDOWS.map((window) => (
                    <option key={window.seconds} value={window.seconds}>
                      {window.label}
                    </option>
                  ))}
                  {!WINDOWS.some((window) => window.seconds === draft.windowSeconds) && (
                    <option value={draft.windowSeconds}>{windowLabel(draft.windowSeconds)}</option>
                  )}
                </select>
              </label>
              {latency && (
                <>
                  <label className="text-xs">
                    Percentile
                    <input
                      aria-label="Percentile"
                      type="number"
                      min={0}
                      max={100}
                      className={input}
                      value={draft.percentile}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          percentile: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label className="text-xs">
                    Latency measurement
                    <input
                      aria-label="Latency measurement"
                      list="latency-measurements"
                      className={input}
                      value={draft.measurement}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          measurement: e.target.value,
                        })
                      }
                    />
                    <datalist id="latency-measurements">
                      {measurementOptions.map((measurement) => (
                        <option key={measurement.value} value={measurement.value}>
                          {measurement.label}
                        </option>
                      ))}
                    </datalist>
                  </label>
                </>
              )}
            </div>
          )}
          <fieldset>
            <legend className="mb-2 text-xs">Delivery channels</legend>
            <div className="flex flex-wrap gap-3">
              {channels.map((channel) => (
                <label key={channel.id} className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={draft.channelIds.includes(channel.id)}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        channelIds: e.target.checked
                          ? [...draft.channelIds, channel.id]
                          : draft.channelIds.filter((id) => id !== channel.id),
                      })
                    }
                  />
                  {channel.name}
                </label>
              ))}
            </div>
            {projectChannels.data?.more && (
              <Btn
                type="button"
                className="mt-2"
                onClick={() =>
                  void projectChannels
                    .loadMore()
                    .catch(() => toast.error("Failed to load more channels."))
                }
              >
                More channels
              </Btn>
            )}
            {noChannels && (
              <p className="text-xs text-muted-foreground">No project channels configured.</p>
            )}
            {channels.length > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                Leave every channel unchecked to target all project channels.
              </p>
            )}
          </fieldset>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Btn type="button" onClick={() => setDraft(null)}>
              Cancel
            </Btn>
            <Btn
              variant="primary"
              type="submit"
              disabled={
                saving ||
                !draft.name.trim() ||
                noChannels ||
                (latency &&
                  (!draft.measurement ||
                    !Number.isFinite(draft.percentile) ||
                    draft.percentile < 0 ||
                    draft.percentile > 100))
              }
            >
              {saving ? "Saving…" : "Save rule"}
            </Btn>
          </div>
        </form>
      )}

      {loading && (
        <p className="py-6 text-center text-sm text-muted-foreground">Loading alert rules…</p>
      )}
      {loadError && (
        <div role="alert" className="space-y-2 py-4 text-sm text-destructive">
          <p>{loadError}</p>
          <Btn onClick={reload}>Retry</Btn>
        </div>
      )}
      <div className="divide-y border-y">
        {rules?.map((rule) => (
          <div key={rule.id} className="flex flex-wrap items-start gap-3 py-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-medium">{rule.name}</h3>
                <Pill>
                  {TRIGGERS.find((entry) => entry.value === rule.trigger)?.label ?? rule.trigger}
                </Pill>
                {rule.channels.length === 0 && <Pill>all channels</Pill>}
                {rule.metric === "fatal_count" && <Pill tone="destructive">critical</Pill>}
                {noChannels && <Pill tone="destructive">no channels</Pill>}
              </div>
              <p className="mt-1 break-words font-mono text-xs text-muted-foreground">
                {rule.trigger === "threshold" ? (
                  <>
                    {rule.metric === "latency"
                      ? `latency p${rule.percentile ?? "—"}`
                      : (rule.metric ?? "—")}{" "}
                    {rule.operator === "lt" ? "<" : ">"} {rule.threshold ?? "—"}
                    {rule.metric === "latency" ? "ms" : ""} over {windowLabel(rule.windowSeconds)}
                    {rule.measurement
                      ? ` · ${
                          MEASUREMENTS.find((known) => known.value === rule.measurement)?.label ??
                          rule.measurement
                        }`
                      : ""}
                  </>
                ) : (
                  rule.trigger.replace("_", " ")
                )}
              </p>
              <div className="mt-2 flex flex-wrap gap-1">
                {rule.channels.map((channel) => (
                  <Pill key={channel.id}>{channel.name}</Pill>
                ))}
                {rule.lastTriggeredAt && (
                  <span className="text-xs text-muted-foreground">
                    last fired {timeAgoReal(rule.lastTriggeredAt)}
                  </span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {canWrite && (
                <>
                  <Btn
                    title="Edit rule"
                    aria-label={`Edit rule ${rule.name}`}
                    onClick={() => {
                      setDraft(draftFor(rule));
                      setError("");
                    }}
                  >
                    <Pencil className="h-4 w-4" />
                  </Btn>
                  <Btn
                    title="Delete rule"
                    aria-label={`Delete rule ${rule.name}`}
                    variant="danger"
                    onClick={() => setRemoving(rule)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Btn>
                </>
              )}
              <Toggle
                label={`Toggle ${rule.name}`}
                disabled={!canWrite}
                on={rule.isEnabled}
                onChange={(enabled) => {
                  if (toggling !== rule.id) void toggle(rule, enabled);
                }}
              />
            </div>
          </div>
        ))}
        {!loading && rules?.length === 0 && (
          <p className="py-6 text-center text-sm text-muted-foreground">No alert rules yet.</p>
        )}
      </div>
      {data?.more && (
        <div className="flex justify-center">
          <Btn onClick={() => void loadMore().catch(() => toast.error("Failed to load more rules."))}>
            Load more rules
          </Btn>
        </div>
      )}
      <ConfirmAction
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`Delete ${removing?.name}?`}
        description="This removes the alert rule and its channel targets."
        label="Delete rule"
        danger
        onConfirm={async () => {
          if (!removing) return;
          try {
            await api.delete(`/api/apps/${appId}/rules/${removing.id}`);
            mutate((current) => ({
              ...current,
              rules: current.rules.filter(({ id }) => id !== removing.id),
            }));
            setRemoving(null);
            toast.success("Alert rule deleted");
          } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "Could not delete the rule");
          }
        }}
      />
    </section>
  );
}
