import { useState, type ReactNode } from "react";
import {
  cardFormats,
  cardSummaries,
  type CardFormat,
  type CardSummary,
  type MetricCard,
} from "shared/metric-cards";
import { call, client } from "@/lib/client";
import { cardValue, formatCardValue, positionBetween } from "@/lib/metric-cards";
import { useCardStats } from "@/hooks/use-metric-cards";
import { useMeasurements } from "@/hooks/use-alerts";
import { Btn, Skeleton, Stat } from "@/components/ui-kit";
import { ConfirmAction } from "@/components/confirm-action";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const summaryLabels: Record<CardSummary, string> = {
  p50: "p50",
  p75: "p75",
  p95: "p95",
  p99: "p99",
  mean: "average",
  latest: "latest",
  per_minute: "per minute",
  increase_per_minute: "increase per minute",
};

const formatLabels: Record<CardFormat, string> = {
  duration: "Duration (milliseconds)",
  percent: "Percent (a 0–1 ratio)",
  number: "Number",
};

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

function CardForm({
  appId,
  card,
  onClose,
  onSaved,
}: {
  appId: string;
  /** The card to edit; none adds a card. */
  card?: MetricCard;
  onClose: () => void;
  onSaved: () => void;
}) {
  const cards = client.api.apps({ appId })["metric-cards"];
  const [draft, setDraft] = useState({
    label: card?.label ?? "",
    metric: card?.metric ?? "",
    dimension: card?.dimension ?? "",
    summary: card?.summary ?? ("p75" as CardSummary),
    format: card?.format ?? ("number" as CardFormat),
    suffix: card?.suffix ?? "",
  });
  const measurements = useMeasurements(appId, draft.metric, true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setError(null);
    const body = { ...draft, dimension: draft.dimension.trim() || null };
    try {
      await call(card ? cards({ cardId: card.id }).patch(body) : cards.post(body));
      onSaved();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to save the card.");
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{card ? "Edit card" : "Add a card"}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field label="Label">
            <input
              autoFocus
              aria-label="Card label"
              className={inputCls}
              maxLength={200}
              value={draft.label}
              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
            />
          </Field>
          <Field label="Metric">
            <input
              aria-label="Card metric"
              list="metric-card-measurements"
              className={inputCls}
              maxLength={200}
              value={draft.metric}
              onChange={(e) => setDraft({ ...draft, metric: e.target.value })}
            />
            <datalist id="metric-card-measurements">
              {measurements.map((measurement) => (
                <option key={measurement} value={measurement} />
              ))}
            </datalist>
          </Field>
          <Field label="Dimension (optional: a transaction, release or label set)">
            <input
              aria-label="Card dimension"
              className={inputCls}
              value={draft.dimension}
              onChange={(e) => setDraft({ ...draft, dimension: e.target.value })}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Show">
              <select
                aria-label="Card summary"
                className={inputCls}
                value={draft.summary}
                onChange={(e) => setDraft({ ...draft, summary: e.target.value as CardSummary })}
              >
                {cardSummaries.map((summary) => (
                  <option key={summary} value={summary}>
                    {summaryLabels[summary]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="As">
              <select
                aria-label="Card format"
                className={inputCls}
                value={draft.format}
                onChange={(e) => setDraft({ ...draft, format: e.target.value as CardFormat })}
              >
                {cardFormats.map((format) => (
                  <option key={format} value={format}>
                    {formatLabels[format]}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {draft.format === "number" && (
            <Field label="Suffix (optional)">
              <input
                aria-label="Card suffix"
                className={inputCls}
                maxLength={20}
                value={draft.suffix}
                onChange={(e) => setDraft({ ...draft, suffix: e.target.value })}
              />
            </Field>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Btn type="button" onClick={onClose}>
              Cancel
            </Btn>
            <Btn
              type="submit"
              variant="primary"
              disabled={saving || !draft.label.trim() || !draft.metric.trim()}
            >
              {saving ? "Saving…" : card ? "Save card" : "Add card"}
            </Btn>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CardStat({ appId, card, tick }: { appId: string; card: MetricCard; tick: number }) {
  const stats = useCardStats(appId, card, tick);
  return (
    <Stat
      label={card.label}
      value={
        stats.error ? (
          <Btn aria-label={`Retry ${card.label}`} onClick={stats.reload}>
            Retry
          </Btn>
        ) : stats.loading && stats.data === null ? (
          <span role="status" aria-label={`Loading ${card.label}`}>
            <Skeleton className="my-1 h-6 w-16" />
          </span>
        ) : (
          formatCardValue(card, cardValue(card, stats.data))
        )
      }
      hint={[summaryLabels[card.summary], card.dimension, "24h"].filter(Boolean).join(" · ")}
    />
  );
}

export function MetricCardsRow({
  appId,
  cards,
  tick,
  canWrite,
  onChange,
}: {
  appId: string;
  cards: MetricCard[];
  tick: number;
  canWrite: boolean;
  /** The cards a write returned (a reset), else none: read the list again. */
  onChange: (cards?: MetricCard[]) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<{ card?: MetricCard } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cardsApi = client.api.apps({ appId })["metric-cards"];
  const run = async (write: () => Promise<unknown>) => {
    setError(null);
    try {
      const result = await write();
      onChange(Array.isArray(result) ? result : undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to change the cards.");
      onChange();
    }
  };
  const move = (card: MetricCard, before?: MetricCard, after?: MetricCard) =>
    run(() =>
      call(
        cardsApi({ cardId: card.id }).patch({
          position: positionBetween(before?.position, after?.position),
        }),
      ),
    );

  return (
    <section className="space-y-3">
      {canWrite && (
        <div className="flex items-center justify-end gap-2">
          {editing && (
            <Btn variant="danger" onClick={() => setConfirmReset(true)}>
              Reset to defaults
            </Btn>
          )}
          <Btn onClick={() => setEditing(!editing)}>{editing ? "Done" : "Edit cards"}</Btn>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {cards.length === 0 && !editing ? (
        <div className="panel p-6 text-center text-sm text-muted-foreground">
          {canWrite ? (
            <Btn variant="primary" onClick={() => setForm({})}>
              Add a card
            </Btn>
          ) : (
            "No cards yet."
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {cards.map((card, index) => (
            <div key={card.id} className="space-y-1">
              <CardStat appId={appId} card={card} tick={tick} />
              {editing && (
                <div className="flex flex-wrap gap-1">
                  <Btn
                    aria-label={`Move ${card.label} left`}
                    disabled={index === 0}
                    onClick={() => void move(card, cards[index - 2], cards[index - 1])}
                  >
                    ←
                  </Btn>
                  <Btn
                    aria-label={`Move ${card.label} right`}
                    disabled={index === cards.length - 1}
                    onClick={() => void move(card, cards[index + 1], cards[index + 2])}
                  >
                    →
                  </Btn>
                  <Btn onClick={() => setForm({ card })}>Edit</Btn>
                  <Btn
                    variant="danger"
                    onClick={() => void run(() => call(cardsApi({ cardId: card.id }).delete()))}
                  >
                    Remove
                  </Btn>
                </div>
              )}
            </div>
          ))}
          {editing && cards.length < 12 && (
            <button
              type="button"
              onClick={() => setForm({})}
              className="panel flex min-h-24 items-center justify-center border-dashed text-sm text-muted-foreground hover:text-foreground"
            >
              + Add card
            </button>
          )}
        </div>
      )}
      {form && (
        <CardForm
          appId={appId}
          {...(form.card ? { card: form.card } : {})}
          onClose={() => setForm(null)}
          onSaved={onChange}
        />
      )}
      <ConfirmAction
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        onConfirm={() => {
          setConfirmReset(false);
          void run(() => call(cardsApi.reset.post()));
        }}
        title="Reset the cards?"
        description="This replaces every card of this app with its platform's defaults."
        label="Reset"
        danger
      />
    </section>
  );
}
