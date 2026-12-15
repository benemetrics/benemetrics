import { useState } from "react";
import type { Segment } from "@/lib/data";
import type { FlagView } from "@/lib/flag-view";
import { call, client } from "@/lib/client";
import { Btn } from "@/components/ui-kit";
import { useParams } from "@/components/app-link";
import { audienceSentence, splitSentence, toBackendVariants } from "@/lib/flag-view";
const inputClass =
  "w-full min-w-0 rounded-md border bg-card px-2 py-2 text-sm outline-none focus:border-primary";

export function FlagGroups({
  flag,
  groups,
  onChange,
  disabled,
}: {
  flag: Pick<FlagView, "flagId" | "key" | "groups" | "variants" | "defaultValue">;
  groups: Segment[];
  onChange: (groupIds: string[]) => void;
  disabled?: boolean;
}) {
  const { projectId } = useParams();
  const [preview, setPreview] = useState<Record<string, string>>({});
  const [result, setResult] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const attached = groups.filter((g) => flag.groups.includes(g.id));
  const attrs = [
    ...new Set(["user.id", ...attached.flatMap((g) => g.rules.map((r) => r.attribute))]),
  ];

  const check = async () => {
    setPreviewError("");
    setResult(null);
    const targetingKey = preview["user.id"]?.trim() || `preview-${crypto.randomUUID()}`;
    const context: Record<string, string> = {};
    for (const [key, value] of Object.entries(preview)) {
      if (!value.trim() || key === "user.id") continue;
      const stripped = key.includes(".") ? key.split(".").slice(1).join(".") : key;
      if (stripped) context[stripped] = value;
    }
    if (flag.groups.length === 0) {
      setResult("No groups attached — this flag serves nobody");
      return;
    }
    setPending(true);
    try {
      const dry = await call(
        client.api
          .projects({ projectId })
          ["feature-flags"]({ id: flag.flagId })
          ["dry-run"].post({
            targetingKey,
            context,
            segments: flag.groups,
            variants: toBackendVariants(flag.variants),
          }),
      );
      if (dry.reason === "DEFAULT") {
        setResult(`Not in an attached group · default ${JSON.stringify(flag.defaultValue)}`);
      } else if (dry.variant === "default") {
        setResult(
          `In attached groups, landed on the default arm · ${JSON.stringify(flag.defaultValue)}`,
        );
      } else {
        setResult(
          `In attached groups · variant ${dry.variant} (${JSON.stringify(dry.value ?? null)})`,
        );
      }
    } catch (cause) {
      setPreviewError(cause instanceof Error ? cause.message : "Preview failed.");
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="space-y-3" aria-label={`User groups for ${flag.key}`}>
      <p className="text-xs text-muted-foreground">
        New flags start with no audience. The flag only serves users in the groups you attach.
      </p>
      <div className="flex flex-wrap gap-2 text-xs">
        {groups.map((g) => {
          const on = flag.groups.includes(g.id);
          return (
            <label
              key={g.id}
              className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 ${
                on ? "border-primary bg-primary/10 text-primary" : "bg-card"
              }`}
            >
              <input
                type="checkbox"
                className="accent-primary"
                checked={on}
                disabled={disabled}
                aria-label={`Attach ${g.name} to ${flag.key}`}
                onChange={(e) => {
                  onChange(
                    e.target.checked
                      ? [...flag.groups, g.id]
                      : flag.groups.filter((id) => id !== g.id),
                  );
                  setResult(null);
                }}
              />
              {g.name}
            </label>
          );
        })}
      </div>
      <p className="text-xs" aria-label="Who gets this flag">
        <span className="font-medium">Who:</span>{" "}
        <span className="font-mono">[{attached.map((g) => g.name).join(", ")}]</span>.{" "}
        {audienceSentence(attached)} × {splitSentence(flag.variants)}.
      </p>
      {attached.length === 0 && (
        <p role="note" className="text-xs font-medium text-destructive">
          No groups attached — this flag serves nobody. Attach a group to serve anyone.
        </p>
      )}
      <details className="rounded-lg border bg-muted/20 px-3 py-2">
        <summary className="cursor-pointer text-xs font-medium">User preview</summary>
        <form
          className="mt-2 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void check();
          }}
        >
          <div className="grid gap-2 sm:grid-cols-2">
            {attrs.map((a) => (
              <label key={a} className="text-xs">
                {a}
                <input
                  className={inputClass}
                  value={preview[a] ?? ""}
                  onChange={(e) => {
                    setPreview({ ...preview, [a]: e.target.value });
                    setResult(null);
                  }}
                />
              </label>
            ))}
          </div>
          <Btn type="submit" disabled={pending}>
            {pending ? "Checking…" : "Check user"}
          </Btn>
          {result && (
            <p role="status" className="break-all text-xs text-primary">
              {result}
            </p>
          )}
          {previewError && (
            <p role="alert" className="text-xs text-destructive">
              {previewError}
            </p>
          )}
        </form>
      </details>
    </section>
  );
}
