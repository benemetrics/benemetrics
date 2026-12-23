import { Link } from "@/components/app-link";
import { Loader2, MonitorPlay } from "lucide-react";
import type { ReactNode } from "react";
import type { Level } from "@/lib/data";
import { cn } from "@/lib/utils";

export const inputCls =
  "w-full rounded-md border bg-card px-2 py-1.5 text-sm outline-none focus:border-primary";

export const formInputCls =
  "w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1 text-xs text-muted-foreground">
      {label}
      {children}
    </label>
  );
}

const levelClass: Record<Level, string> = {
  fatal: "bg-destructive/20 text-destructive border-destructive/40",
  error: "bg-destructive/10 text-destructive border-destructive/30",
  warning: "bg-warning/10 text-warning border-warning/30",
  info: "bg-info/10 text-info border-info/30",
};

export function LevelBadge({ level }: { level: Level }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-sm border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider",
        levelClass[level],
      )}
    >
      {level}
    </span>
  );
}

export function formatReplayDuration(seconds?: number) {
  if (!seconds) return "";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function ReplayBadge({
  duration,
  className,
  onClick,
}: {
  duration?: number | undefined;
  className?: string;
  onClick?: () => void;
}) {
  const content = (
    <>
      <MonitorPlay className="h-3 w-3" aria-hidden />
      replay{duration ? ` ${formatReplayDuration(duration)}` : ""}
    </>
  );
  if (!onClick) {
    return (
      <span
        title="Session replay available (rrweb)"
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-sm border border-primary/40 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-primary",
          className,
        )}
      >
        {content}
      </span>
    );
  }
  return (
    <button
      type="button"
      title="Watch session replay (rrweb)"
      aria-label={`Watch session replay${duration ? `, ${formatReplayDuration(duration)}` : ""}`}
      onClick={onClick}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-primary/40 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-primary hover:bg-primary/20",
        className,
      )}
    >
      {content}
    </button>
  );
}

/**
 * A piece of a page without its data: a spinner while it loads, then a dash
 * (it failed, or was not found), the error on hover.
 */
export function Pending({ loading, error }: { loading: boolean; error: string | null }) {
  return loading ? (
    <Loader2 role="status" aria-label="Loading" className="inline h-3 w-3 animate-spin" />
  ) : (
    <span title={error ?? "Not found"}>—</span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("animate-pulse rounded-md bg-muted", className)} />;
}

export function Pill({
  children,
  tone = "muted",
}: {
  children: ReactNode;
  tone?: "muted" | "primary" | "warning" | "destructive";
}) {
  const tones = {
    muted: "bg-muted text-muted-foreground border-border",
    primary: "bg-accent text-accent-foreground border-primary/30",
    warning: "bg-warning/10 text-warning border-warning/30",
    destructive: "bg-destructive/10 text-destructive border-destructive/30",
  };
  return (
    <span
      className={cn(
        "inline-flex max-w-full flex-wrap items-center gap-1 break-all rounded-sm border px-1.5 py-0.5 font-mono text-[11px]",
        tones[tone],
      )}
    >
      {children}
    </span>
  );
}

export function Toggle({
  on,
  onChange,
  label,
  disabled,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn(
        "relative h-5 w-9 shrink-0 rounded-full border transition-colors disabled:opacity-50",
        on ? "border-primary bg-primary/30" : "border-border bg-muted",
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 h-3.5 w-3.5 rounded-full transition-all",
          on ? "left-[18px] bg-primary" : "left-0.5 bg-muted-foreground",
        )}
      />
    </button>
  );
}

export function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="panel p-4">
      <div className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 text-2xl font-semibold">{value}</div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

export function Crumbs({
  items,
}: {
  items: { label: string; to?: string; params?: Record<string, string>; state?: unknown }[];
}) {
  return (
    <nav className="flex flex-wrap items-center gap-1 font-mono text-xs text-muted-foreground">
      <span className="text-primary">~</span>
      {items.map((it, i) => (
        <span key={i} className="flex min-w-0 max-w-full items-center gap-1 break-all">
          <span>/</span>
          {it.to ? (
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            <Link
              to={it.to as any}
              params={it.params as any}
              state={it.state}
              className="hover:text-foreground"
            >
              {it.label}
            </Link>
          ) : (
            <span className="text-foreground">{it.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

export function Btn({
  children,
  variant = "ghost",
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger" }) {
  const v = {
    primary: "bg-primary text-primary-foreground hover:bg-primary/90 border-primary",
    ghost: "bg-secondary text-secondary-foreground hover:bg-muted border-border",
    danger: "bg-destructive/10 text-destructive hover:bg-destructive/20 border-destructive/30",
  };
  return (
    <button
      {...props}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-50",
        v[variant],
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Sparkline({ data, label, className }: { data: number[]; label: string; className?: string }) {
  const max = Math.max(...data, 1);
  const width = 96;
  const height = 24;
  const barWidth = width / data.length;
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={cn("h-6 w-24 shrink-0", className)}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      {data.map((value, i) => {
        const barHeight = Math.max(1, (value / max) * height);
        return (
          <rect
            key={i}
            x={i * barWidth + 0.5}
            y={height - barHeight}
            width={barWidth - 1}
            height={barHeight}
            className="fill-primary/70"
          />
        );
      })}
    </svg>
  );
}
