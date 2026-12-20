export type SuggestionRef = { path: string; from: number; to: number };

export interface AiSettings {
  dailyLimit: number | null;
  autoMinRate: number | null;
  repoUrl: string | null;
  repoBranch: string | null;
  sendSource: boolean;
}

export function validRepoUrl(value: string): boolean {
  if (value.length > 255 || /[?#\\]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  const [owner, repo, ...rest] = url.pathname.slice(1).split("/");
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !!owner &&
    !!repo &&
    rest.length === 0 &&
    !repo.endsWith(".git")
  );
}

export function validAiSettings({ dailyLimit, autoMinRate, repoUrl, repoBranch }: AiSettings): boolean {
  return (
    (dailyLimit === null ||
      (Number.isInteger(dailyLimit) && dailyLimit > 0 && dailyLimit <= 2_147_483_647)) &&
    (autoMinRate === null ||
      (dailyLimit !== null && Math.fround(autoMinRate) > 0 && Number.isFinite(Math.fround(autoMinRate)))) &&
    (repoUrl === null || validRepoUrl(repoUrl)) &&
    (repoBranch === null || (repoBranch.length > 0 && repoBranch.length <= 255 && !/\s|\.\./.test(repoBranch)))
  );
}
