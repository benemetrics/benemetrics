import { useState } from "react";
import type { Frame } from "@/lib/data";
import { cn } from "@/lib/utils";

export function StackTrace({
  type,
  message,
  frames,
}: {
  type: string;
  message: string;
  frames: Frame[];
}) {
  const [appOnly, setAppOnly] = useState(true);
  const shown = appOnly ? frames.filter((f) => f.inApp) : frames;

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="font-mono text-xs uppercase tracking-wider text-muted-foreground">
          Stack trace
        </h3>
        <div className="flex gap-1 rounded-md bg-muted p-0.5 text-xs">
          {(
            [
              ["App only", true],
              ["Full", false],
            ] as const
          ).map(([l, v]) => (
            <button
              key={l}
              onClick={() => setAppOnly(v)}
              className={cn(
                "rounded-sm px-2 py-0.5",
                appOnly === v ? "bg-card shadow-sm" : "text-muted-foreground",
              )}
            >
              {l}
            </button>
          ))}
        </div>
      </div>
      <div className="overflow-hidden rounded-lg border bg-code font-mono text-xs">
        <div className="break-words border-b px-3 py-2 text-destructive">
          {type}: {message}
        </div>
        {shown.length === 0 && (
          <div className="px-3 py-2 text-muted-foreground">No stack trace available.</div>
        )}
        {shown.map((f, idx) => (
          <div key={idx} className="border-b last:border-0">
            <div
              className={cn("flex flex-wrap gap-x-2 break-all px-3 py-2", !f.inApp && "opacity-50")}
            >
              <span className="text-muted-foreground">at</span>
              <span className="font-semibold text-warning">{f.fn}</span>
              <span className="text-muted-foreground">
                ({f.file}:<span className="text-foreground">{f.line}</span>:{f.col})
              </span>
            </div>
            {f.context && (
              <pre className="overflow-x-auto bg-card py-1">
                {f.context.map((c) => (
                  <div
                    key={c.line}
                    className={cn("px-3", c.line === f.line && "bg-destructive/10 text-foreground")}
                  >
                    <span className="mr-4 inline-block w-8 text-right text-muted-foreground">
                      {c.line}
                    </span>
                    {c.code}
                  </div>
                ))}
              </pre>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
