import { Check, ChevronDown, Copy, Save } from "lucide-react";
import { useMemo, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { toast } from "sonner";
import {
  availableSources,
  baselineTargets,
  runBatch,
  suggestMappings,
  type ParserKind,
  type Pipeline,
} from "shared/log-pipeline";
import {
  assignSource,
  kubernetesYaml,
  mappingRows,
  pipelineFor,
  sourceType,
} from "@/lib/log-setup";
import { copyToClipboard } from "@/lib/clipboard";
import { api, appDsn } from "@/lib/api";
import type { AppOutlet } from "@/hooks/use-apps";
import { Btn } from "@/components/ui-kit";
import { cn } from "@/lib/utils";
import { Link, useParams } from "@/components/app-link";

const input = "w-full min-w-0 rounded-md border bg-background px-2.5 py-2 font-mono text-xs";

export default function LogSetupPage() {
  const params = useParams();
  const { app, reload, canWrite } = useOutletContext<AppOutlet>();
  const [p, setP] = useState<Pipeline>(() => pipelineFor(app.service?.logConfig ?? null));
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [receiptTime] = useState(() => new Date().toISOString());
  const update = (next: Pipeline) => {
    setP(next);
    setDirty(true);
  };
  const sources = useMemo(() => availableSources(p), [p]);
  const batch = useMemo(() => runBatch(p, receiptTime), [p, receiptTime]);
  const fields = Object.assign({}, ...batch.results.map((r) => r.fields)) as Record<
    string,
    unknown
  >;
  const rows = mappingRows(p, sources);
  const targets = baselineTargets();
  const required = targets.filter((t) => t.required);
  const optional = targets.filter((t) => !t.required);
  const errors = [...new Set(batch.results.flatMap((r) => r.errors))];
  const save = async () => {
    setSaving(true);
    try {
      const version = p.version + 1;
      await api.put(`/api/apps/${params.appId}/log-config`, {
        format: p.format,
        regex: p.regex,
        mappings: p.mappings,
        unmapped: p.unmapped,
        version,
      });
      setP({ ...p, version });
      setDirty(false);
      reload();
      toast.success("Log mapping saved");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save log mapping");
    } finally {
      setSaving(false);
    }
  };
  const yaml = kubernetesYaml(appDsn(app));
  return (
    <div className="min-w-0">
      {!app.service?.logConfig && (
        <p className="mb-4 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          No log mapping saved yet — logs need a mapping. Metrics need a target:{" "}
          <Link
            to="/projects/$projectId/apps/$appId/metrics-setup"
            params={params}
            className="text-primary hover:underline"
          >
            Metrics setup
          </Link>
          .
        </p>
      )}
      <section className="pb-6" aria-labelledby="example-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 id="example-heading" className="flex items-center gap-3 font-semibold">
            <span className="font-mono text-xs text-muted-foreground">01</span> Example log
          </h2>
          <div role="group" aria-label="Log format" className="flex gap-1">
            {(["json", "logfmt", "regex"] as const).map((format: ParserKind) => (
              <Btn
                key={format}
                aria-pressed={p.format === format}
                className={cn(
                  "px-3 py-1 font-mono text-xs",
                  p.format === format && "border-primary bg-accent text-accent-foreground",
                )}
                onClick={() => {
                  const next = { ...p, format };
                  update(suggestMappings(next, availableSources(next)).pipeline);
                }}
              >
                {format.toUpperCase()}
              </Btn>
            ))}
          </div>
        </div>
        {p.format === "regex" && (
          <label className="mb-3 block text-xs text-muted-foreground">
            Regex pattern
            <input
              aria-label="Regex pattern"
              className={cn(input, "mt-1")}
              value={p.regex}
              onChange={(e) => update({ ...p, regex: e.target.value })}
            />
          </label>
        )}
        <textarea
          aria-label="Example log"
          spellCheck={false}
          className={cn(input, "h-32 resize-y bg-code p-4 leading-relaxed")}
          placeholder="Paste an example log…"
          value={p.samples}
          onChange={(e) => {
            const next = { ...p, samples: e.target.value };
            update(suggestMappings(next, availableSources(next)).pipeline);
          }}
        />
      </section>

      <section className="border-t pt-5" aria-labelledby="mapping-heading">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 id="mapping-heading" className="flex items-center gap-3 font-semibold">
            <span className="font-mono text-xs text-muted-foreground">02</span> Field mapping
          </h2>
          {canWrite && (
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">
                {dirty ? "Unsaved changes" : ""}
              </span>
              <Btn variant="primary" disabled={saving} onClick={save}>
                <Save className="h-3.5 w-3.5" />
                {saving ? "Saving…" : "Save"}
              </Btn>
            </div>
          )}
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_minmax(0,1fr)] gap-2 border-b pb-2 text-[10px] font-medium uppercase text-muted-foreground sm:grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)] sm:gap-5 sm:text-xs">
          <span>Source field</span>
          <span>Type</span>
          <span>Platform field</span>
        </div>
        {rows.map((row, i) => {
          const t = targets.find((t) => t.name === row.target);
          const example = fields[row.source];
          return (
            <div
              key={row.required ? row.target : row.source}
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_4.5rem_minmax(0,1fr)] items-center gap-2 border-b py-3 sm:grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)] sm:gap-5",
                row.required && "bg-accent/30",
                i === required.length && "mt-3 border-t",
              )}
            >
              <div className="min-w-0">
                <select
                  aria-label={
                    row.required ? `Source for ${row.target}` : `Source field ${row.source}`
                  }
                  className={input}
                  value={row.source}
                  onChange={(e) => {
                    if (row.target) update(assignSource(p, row.target, e.target.value));
                  }}
                  disabled={!row.required}
                >
                  {row.required && <option value="">Select source…</option>}
                  {[...new Set([...sources, ...(row.source ? [row.source] : [])])].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                {example !== undefined && (
                  <span
                    className="mt-1 block truncate font-mono text-[10px] text-muted-foreground"
                    title={String(example)}
                  >
                    {typeof example === "object" ? JSON.stringify(example) : String(example)}
                  </span>
                )}
              </div>
              <span className="break-words font-mono text-[11px] text-muted-foreground">
                {row.source && example !== undefined ? sourceType(example) : "—"}
              </span>
              <div className="min-w-0">
                {row.required ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="break-all font-mono text-xs font-medium">{row.target}</span>
                    <span className="text-[10px] font-medium text-primary">Required</span>
                  </div>
                ) : (
                  <select
                    aria-label={`Platform field for ${row.source}`}
                    className={input}
                    value={row.target}
                    onChange={(e) => {
                      const cleared = {
                        ...p,
                        mappings: p.mappings.filter((m) => m.target !== row.target || !row.target),
                      };
                      update(
                        e.target.value
                          ? assignSource(cleared, e.target.value, row.source)
                          : cleared,
                      );
                    }}
                  >
                    <option value="">Not mapped</option>
                    {optional.map((field) => (
                      <option key={field.name} value={field.name}>
                        {field.name}
                      </option>
                    ))}
                  </select>
                )}
                <span className="mt-1 block break-words text-[10px] text-muted-foreground">
                  {row.required
                    ? `${t?.type ?? "text"}${t?.default ? ` · default: ${t.default === "$receipt" ? "receipt time" : t.default}` : ""}`
                    : "Optional"}
                </span>
              </div>
            </div>
          );
        })}
        {sources.length === 0 && (
          <p className="py-3 text-xs text-muted-foreground">No source fields found.</p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 py-4">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={p.unmapped === "preserve"}
              onChange={(e) => update({ ...p, unmapped: e.target.checked ? "preserve" : "drop" })}
            />
            Keep unmapped fields in extra
          </label>
          <div role="status" className="flex items-center gap-2 text-xs">
            <Check className="h-3.5 w-3.5 text-success" />
            <span>{batch.passed} passed</span>
            {batch.defaulted > 0 && (
              <span className="text-warning">· {batch.defaulted} defaulted</span>
            )}
            {batch.failed > 0 && <span className="text-destructive">· {batch.failed} failed</span>}
          </div>
        </div>
        {errors.length > 0 && (
          <p role="alert" className="mb-3 break-words text-xs text-destructive">
            {errors.join(" · ")}
            {batch.results.some((r) => r.unknownTitle) &&
              " · Missing message produces an unknown record."}
          </p>
        )}
        {batch.results[0] && (
          <details className="text-xs">
            <summary className="flex cursor-pointer items-center gap-1 text-muted-foreground">
              <ChevronDown className="h-3.5 w-3.5" />
              Preview record
            </summary>
            <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-code p-3 font-mono text-[11px]">
              {JSON.stringify(batch.results[0].record, null, 2)}
            </pre>
          </details>
        )}
      </section>

      <details className="mt-6 border-t pt-4">
        <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium">
          <ChevronDown className="h-4 w-4 text-muted-foreground" />
          Kubernetes pod YAML
        </summary>
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-xs text-muted-foreground">
            Destination · replace YOUR_APP_IMAGE; app writes to /var/log/app/*.log
          </span>
          <Btn
            title="Copy Kubernetes YAML"
            aria-label="Copy Kubernetes YAML"
            onClick={() => copyToClipboard(yaml, "Kubernetes YAML")}
          >
            <Copy className="h-3.5 w-3.5" />
          </Btn>
        </div>
        <pre className="mt-2 max-h-96 overflow-auto rounded-md bg-code p-4 font-mono text-[11px]">
          {yaml}
        </pre>
      </details>
    </div>
  );
}
