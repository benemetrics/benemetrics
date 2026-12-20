export function thirdPartyPackage(
  filename: string,
  modules: Record<string, string> | undefined,
): { name: string; version: string | null } | undefined {
  const segments = filename.split(/[\\/]/);
  const at = segments.lastIndexOf("node_modules");
  const first = segments[at + 1];
  if (at === -1 || !first || first.startsWith(".")) return;
  const name = first.startsWith("@") ? (segments[at + 2] ? `${first}/${segments[at + 2]}` : undefined) : first;
  if (!name) return;
  const declared = modules && Object.hasOwn(modules, name) ? modules[name] : undefined;
  if (typeof declared === "string") return { name, version: declared };
  const prefix = `${name.replace("/", "+")}@`;
  const pnpm = segments.find((segment) => segment.startsWith(prefix));
  return { name, version: pnpm?.slice(prefix.length).split("_")[0] || null };
}
