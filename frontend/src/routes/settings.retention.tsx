import { useEffect, useState } from "react";
import { Clock, Save } from "lucide-react";
import { toast } from "sonner";
import { Btn } from "@/components/ui-kit";
import { useEventsRetention, type TtlUnit } from "@/hooks/use-permissions";

const UNITS: TtlUnit[] = ["day", "week", "month", "year"];
const MAX_AMOUNT = 1200;

export default function RetentionPage() {
  const {
    ttl, loading, error: loadError, s3Error,
    save, reload,
  } = useEventsRetention();
  const [amount, setAmount] = useState("0");
  const [unit, setUnit] = useState<TtlUnit>("day");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Seed the form on (re)load only: a save response must not overwrite what
  // the user typed while it was in flight.
  useEffect(() => {
    if (loading) return;
    setAmount(String(ttl?.amount ?? 0));
    setUnit(ttl?.unit ?? "day");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  if (loading) {
    return <div className="panel p-6 text-sm text-muted-foreground">Loading event TTL…</div>;
  }
  if (loadError) {
    return (
      <div role="alert" className="panel space-y-3 p-4 text-sm text-destructive">
        <p>{loadError}</p>
        <Btn onClick={reload}>Retry</Btn>
      </div>
    );
  }

  const saveTtl = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    const value = Number(amount);
    if (!amount.trim() || !Number.isInteger(value) || value < 0 || value > MAX_AMOUNT) {
      setError(`Enter a whole number between 0 and ${MAX_AMOUNT}.`);
      return;
    }
    setSaving(true);
    try {
      const result = await save({ amount: value, unit });
      toast.success("Event TTL saved");
      if (result.s3Error) {
        toast.warning(`S3 retention not updated: ${result.s3Error}`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save event TTL.");
    } finally {
      setSaving(false);
    }
  };

  const savedLabel = ttl
    ? `${ttl.amount} ${ttl.unit}${ttl.amount === 1 ? "" : "s"}`
    : "No TTL · keep forever";

  return (
    <section className="space-y-6">
      <title>Events retention — benemetrics</title>
      <div className="flex items-center gap-3">
        <Clock className="h-5 w-5 text-muted-foreground" />
        <h2 className="font-semibold">Events retention</h2>
      </div>
      <form className="max-w-lg space-y-5" onSubmit={(e) => void saveTtl(e)} noValidate>
        <div className="space-y-2">
          <label htmlFor="event-ttl" className="block text-sm font-medium">
            Event TTL
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <input
              id="event-ttl"
              type="number"
              min="0"
              max={MAX_AMOUNT}
              step="1"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "ttl-error" : undefined}
              className="w-32 rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            />
            <select
              aria-label="TTL unit"
              value={unit}
              onChange={(e) => setUnit(e.target.value as TtlUnit)}
              className="rounded-md border bg-background px-3 py-2 text-sm"
            >
              {UNITS.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <span className="text-sm text-muted-foreground">0 removes the TTL</span>
          </div>
          {error && (
            <p id="ttl-error" role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {s3Error && (
            <p role="status" className="text-sm text-warning">
              S3 retention: {s3Error}
            </p>
          )}
        </div>
        <dl className="space-y-3 border-y py-4 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Scope</dt>
            <dd>All projects and apps</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Saved TTL</dt>
            <dd>{savedLabel}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Automatic deletion</dt>
            <dd className={ttl ? "text-warning" : "text-muted-foreground"}>
              {ttl
                ? `Enabled · events older than ${savedLabel} are dropped`
                : "Disabled · keep forever"}
            </dd>
          </div>
        </dl>
        <Btn type="submit" variant="primary" disabled={saving}>
          <Save className="h-4 w-4" />
          {saving ? "Saving…" : "Save TTL"}
        </Btn>
      </form>
    </section>
  );
}
