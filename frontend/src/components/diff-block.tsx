import { cn } from "@/lib/utils";

type Row = { kind: "add" | "del" | "ctx" | "hunk"; text: string; old?: number; next?: number };

export function diffFile(text: string) {
  const header = (prefix: string) => text.split("\n").find((line) => line.startsWith(prefix))?.slice(4).split("\t")[0]!.trim();
  const clean = (path?: string) => (path && path !== "/dev/null" ? path.replace(/^[ab]\//, "") : undefined);
  return clean(header("+++ ")) ?? clean(header("--- "));
}

function parse(text: string) {
  const rows: Row[] = [];
  let old = 0;
  let next = 0;
  let inHunk = false;
  for (const line of text.replace(/\n$/, "").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) {
      inHunk = true;
      old = Number(hunk[1]);
      next = Number(hunk[2]);
      rows.push({ kind: "hunk", text: line });
    } else if (!inHunk && /^(diff |index |--- |\+\+\+ )/.test(line)) continue;
    else if (line.startsWith("+")) rows.push({ kind: "add", text: line.slice(1), next: next++ });
    else if (line.startsWith("-")) rows.push({ kind: "del", text: line.slice(1), old: old++ });
    else rows.push({ kind: "ctx", text: line.slice(1), old: old++, next: next++ });
  }
  return rows;
}

const style = {
  add: "bg-emerald-500/15 text-emerald-900 dark:text-emerald-200",
  del: "bg-red-500/15 text-red-900 dark:text-red-200",
  hunk: "bg-primary/10 text-muted-foreground",
  ctx: "",
};

export function DiffBlock({ text, href, note }: { text: string; href?: string; note?: string }) {
  const file = diffFile(text);
  return (
    <div className="overflow-hidden rounded-md border bg-code font-mono text-xs">
      {file && (
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b bg-muted/50 px-3 py-1.5">
          <span className="break-all font-semibold">{file}</span>
          {href && (
            <span className="font-sans">
              <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`View ${file} on GitHub`} className="text-primary underline">View on GitHub</a>
              {note && <span className="ml-2 text-muted-foreground">{note}</span>}
            </span>
          )}
        </div>
      )}
      <div className="overflow-x-auto py-1">
        <div className="w-max min-w-full">
        {parse(text).map((row, index) => (
          <div key={index} data-diff={row.kind} className={cn("flex whitespace-pre", style[row.kind])}>
            {row.kind !== "hunk" && (
              <>
                <span className="w-9 shrink-0 select-none pr-2 text-right opacity-50">{row.old ?? ""}</span>
                <span className="w-9 shrink-0 select-none pr-2 text-right opacity-50">{row.next ?? ""}</span>
                <span className="w-4 shrink-0 select-none text-center">{{ add: "+", del: "-", ctx: " " }[row.kind]}</span>
              </>
            )}
            <span className={row.kind === "hunk" ? "px-3" : "pr-3"}>{row.text}</span>
          </div>
        ))}
        </div>
      </div>
    </div>
  );
}
