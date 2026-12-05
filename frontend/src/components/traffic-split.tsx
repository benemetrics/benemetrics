import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "@/lib/utils";
import { moveBoundary, parseWeight, remainder } from "@/lib/flag-view";

export const armColors = ["bg-primary", "bg-warning", "bg-success", "bg-info", "bg-destructive"];

export function SplitBar({ arms }: { arms: { key: string; weight: number }[] }) {
  const rest = remainder(arms.map((a) => a.weight));
  return (
    <div className="space-y-1">
      <div
        className="flex h-3 overflow-hidden rounded-full border bg-muted"
        role="img"
        aria-label="Traffic split"
      >
        <div
          className="bg-muted-foreground/25"
          style={{ width: `${rest}%` }}
          title={`default ${rest}%`}
        />
        {arms.map((a, i) => (
          <div
            key={a.key}
            className={armColors[i % armColors.length]}
            style={{ width: `${a.weight}%` }}
            title={`${a.key} ${a.weight}%`}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-3 font-mono text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <i className="h-2 w-2 rounded-full bg-muted-foreground/25" />
          default {rest}%
        </span>
        {arms.map((a, i) => (
          <span key={a.key} className="flex items-center gap-1">
            <i className={cn("h-2 w-2 rounded-full", armColors[i % armColors.length])} />
            {a.key} {a.weight}%
          </span>
        ))}
      </div>
    </div>
  );
}

export function WeightInput({
  label,
  weight,
  max,
  onChange,
  disabled,
}: {
  label: string;
  weight: number;
  max: number;
  onChange: (weight: number) => void;
  disabled?: boolean;
}) {
  const [text, setText] = useState(String(weight));
  useEffect(() => setText(String(weight)), [weight]);
  const set = (w: number) => onChange(Math.max(0, Math.min(max, Math.round(w * 10) / 10)));
  return (
    <div className="flex items-center gap-1">
      <input
        aria-label={`${label} percent`}
        disabled={disabled}
        value={text}
        title='Type a percent or "1 in N"'
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const w = parseWeight(text);
          if (w === null) setText(String(weight));
          else set(w);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            (e.target as HTMLInputElement).blur();
          }
        }}
        className="w-16 rounded-md border bg-card px-1.5 py-1 text-center font-mono text-xs outline-none focus:border-primary"
      />
    </div>
  );
}

export function SplitSlider({
  arms,
  onWeights,
}: {
  arms: { key: string; weight: number }[];
  onWeights: (weights: number[]) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const weights = arms.map((a) => a.weight);
  const rest = remainder(weights);
  const edges = [rest, ...weights]
    .reduce<number[]>((acc, w) => [...acc, (acc.at(-1) ?? 0) + w], [])
    .slice(0, -1);
  // Handles stacked on the same spot would cover each other; fan them out so each stays grabbable.
  const offsets = edges.map((pos, k) => {
    const same = edges.map((p, j) => (p === pos ? j : -1)).filter((j) => j >= 0);
    return same.length > 1 ? (same.indexOf(k) - (same.length - 1) / 2) * 14 : 0;
  });
  const drag = (k: number) => (e: ReactPointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => {
      const box = ref.current?.getBoundingClientRect();
      if (!box) return;
      onWeights(moveBoundary(weights, k, ((ev.clientX - box.left) / box.width) * 100));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div className="space-y-2">
      <div ref={ref} className="relative h-10 select-none touch-none">
        <div className="flex h-full overflow-hidden rounded-lg border">
          {[{ key: "default", weight: rest }, ...arms].map((a, i) => (
            <div
              key={a.key}
              className={cn(
                "flex min-w-0 items-center justify-center overflow-hidden font-mono text-[11px]",
                i === 0
                  ? "bg-muted text-muted-foreground"
                  : cn(armColors[(i - 1) % armColors.length], "text-primary-foreground"),
              )}
              style={{ width: `${a.weight}%` }}
            >
              {a.weight >= 8 && (
                <span className="truncate px-1">
                  {a.key} {a.weight}%
                </span>
              )}
            </div>
          ))}
        </div>
        {edges.map((pos, k) => (
          <button
            type="button"
            key={k}
            role="slider"
            aria-label={`Split between ${k === 0 ? "default" : arms[k - 1]?.key} and ${arms[k]?.key}`}
            aria-valuenow={pos}
            aria-valuemin={0}
            aria-valuemax={100}
            onPointerDown={drag(k)}
            onKeyDown={(e) => {
              const d = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
              if (d) {
                e.preventDefault();
                onWeights(moveBoundary(weights, k, pos + d));
              }
            }}
            className="absolute top-1/2 h-12 w-4 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-md border-2 border-foreground/70 bg-card shadow focus:outline-none focus:ring-2 focus:ring-primary"
            style={{ left: `${pos}%`, marginLeft: offsets[k] }}
          />
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">
        Drag a handle to move people between neighbouring arms, or type exact numbers below.
      </p>
    </div>
  );
}
