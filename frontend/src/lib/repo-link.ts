import { validRepoUrl } from "shared/repo";

export function repoPath(path: string): string | null {
  const segments = path
    .replace(/^webpack:\/\/[^/]*\//, "")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
  return segments.includes("..") ? null : segments.join("/");
}

export function repoLink(repoUrl: string, ref: string, path: string, from: number, to: number): string | null {
  const file = repoPath(path);
  const revision = repoPath(ref);
  if (!validRepoUrl(repoUrl) || !file || !revision) return null;
  const encode = (value: string) => value.split("/").map(encodeURIComponent).join("/");
  return `${repoUrl}/blob/${encode(revision)}/${encode(file)}#L${from}-L${to}`;
}
