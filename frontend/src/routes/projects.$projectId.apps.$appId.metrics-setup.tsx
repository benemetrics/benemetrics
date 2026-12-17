import { Save } from "lucide-react";
import { useState } from "react";
import { useOutletContext } from "react-router-dom";
import { toast } from "sonner";
import { call, client } from "@/lib/client";
import type { ScrapeConfig } from "shared/apps";
import type { AppOutlet } from "@/hooks/use-apps";
import { Btn } from "@/components/ui-kit";
import { cn } from "@/lib/utils";
import { Link, useParams } from "@/components/app-link";

const input = "w-full min-w-0 rounded-md border bg-background px-2.5 py-2 font-mono text-xs";

interface ScrapeForm {
  url: string;
  frequency: string;
  prefixes: string;
}

function toForm(config: ScrapeConfig | null): ScrapeForm {
  return {
    url: config?.url ?? "",
    frequency: String(config?.frequency ?? 60),
    prefixes: (config?.prefixes ?? []).join("\n"),
  };
}

export default function MetricsSetupPage() {
  const params = useParams();
  const { app, updateApp, canWrite } = useOutletContext<AppOutlet>();
  const [form, setForm] = useState<ScrapeForm>(() => toForm(app.scrapeConfig));
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const update = (next: ScrapeForm) => {
    setForm(next);
    setDirty(true);
  };
  const save = async () => {
    const url = form.url.trim();
    const frequency = Number(form.frequency);
    if (!/^https?:\/\/[^/?#\s]+/.test(url)) {
      toast.error("Enter an http:// or https:// URL");
      return;
    }
    if (!Number.isInteger(frequency) || frequency < 60 || frequency > 3600) {
      toast.error("Frequency must be a whole number of seconds from 60 to 3600");
      return;
    }
    const prefixes = form.prefixes
      .split("\n")
      .map((p) => p.trim())
      .filter(Boolean);
    if (prefixes.length > 100) {
      toast.error("Use at most 100 prefixes");
      return;
    }
    setSaving(true);
    try {
      const saved = await call(
        client.api.apps({ appId: params.appId })["scrape-config"].put({
          url,
          frequency,
          prefixes,
        }),
      );
      setForm(toForm(saved.scrapeConfig));
      setDirty(false);
      updateApp(saved);
      toast.success("Scrape target saved");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not save scrape target");
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    setSaving(true);
    try {
      await call(client.api.apps({ appId: params.appId })["scrape-config"].delete());
      updateApp({ scrapeConfig: null });
      setForm(toForm(null));
      setDirty(false);
      toast.success("Scrape target removed");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Could not remove scrape target");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="min-w-0">
      <title>{`${app.name} · Metrics setup — benemetrics`}</title>
      {!app.scrapeConfig && (
        <p className="mb-4 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          No metrics target saved yet — metrics need a target or a push. Logs need a mapping:{" "}
          <Link
            to="/projects/$projectId/apps/$appId/log-setup"
            params={params}
            className="text-primary hover:underline"
          >
            Log setup
          </Link>
          .
        </p>
      )}
      <section className="pb-6" aria-labelledby="target-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 id="target-heading" className="flex items-center gap-3 font-semibold">
            <span className="font-mono text-xs text-muted-foreground">01</span> Scrape target
          </h2>
          {canWrite && (
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">
                {dirty ? "Unsaved changes" : ""}
              </span>
              {app.scrapeConfig && (
                <Btn variant="danger" disabled={saving} onClick={remove}>
                  Remove
                </Btn>
              )}
              <Btn variant="primary" disabled={saving} onClick={save}>
                <Save className="h-3.5 w-3.5" />
                {saving ? "Saving…" : "Save"}
              </Btn>
            </div>
          )}
        </div>
        <label className="block text-xs text-muted-foreground">
          Prometheus exposition URL
          <input
            aria-label="Scrape URL"
            spellCheck={false}
            placeholder="http://host:9090/metrics"
            className={cn(input, "mt-1")}
            value={form.url}
            onChange={(e) => update({ ...form, url: e.target.value })}
          />
        </label>
        <div className="mt-3 grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <label className="block text-xs text-muted-foreground">
            Frequency (seconds)
            <input
              aria-label="Scrape frequency in seconds"
              type="number"
              min={60}
              max={3600}
              step={1}
              className={cn(input, "mt-1")}
              value={form.frequency}
              onChange={(e) => update({ ...form, frequency: e.target.value })}
            />
          </label>
          <label className="block text-xs text-muted-foreground">
            Metric name prefixes, one per line (empty means all)
            <textarea
              aria-label="Metric name prefixes"
              spellCheck={false}
              rows={3}
              placeholder={"checkout_\nhttp_"}
              className={cn(input, "mt-1 resize-y")}
              value={form.prefixes}
              onChange={(e) => update({ ...form, prefixes: e.target.value })}
            />
          </label>
        </div>
      </section>

      <section className="border-t py-5" aria-labelledby="push-heading">
        <h2 id="push-heading" className="flex items-center gap-3 font-semibold">
          <span className="font-mono text-xs text-muted-foreground">02</span> Push metrics
        </h2>
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
          For a service the backend cannot scrape, send the Prometheus text format to this app. The
          name prefixes above apply to what you push.
        </p>
        <pre
          aria-label="Push example"
          className="mt-3 overflow-x-auto rounded-md border bg-code p-3 font-mono text-[11px]"
        >{`curl -X POST --data-binary @metrics.txt \\
  "${window.location.origin}/api/1/metrics?sentry_key=${app.publicKey}"`}</pre>
      </section>

      <section className="border-t pt-5" aria-labelledby="reads-heading">
        <h2 id="reads-heading" className="flex items-center gap-3 font-semibold">
          <span className="font-mono text-xs text-muted-foreground">03</span> What happens next
        </h2>
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
          The backend scrapes the target on your frequency, or takes what you push, and ingests the
          series as this app&apos;s metrics. Labels become tags. The series appear on the existing
          metrics views under their own names.
        </p>
      </section>
    </div>
  );
}
