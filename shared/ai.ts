export type SuggestionRef = { path: string; from: number; to: number };

export interface AiSettings {
  dailyLimit: number | null;
  autoMinRate: number | null;
  sendSource: boolean;
}

export function validAiSettings({ dailyLimit, autoMinRate }: AiSettings): boolean {
  return (
    (dailyLimit === null ||
      (Number.isInteger(dailyLimit) && dailyLimit > 0 && dailyLimit <= 2_147_483_647)) &&
    (autoMinRate === null ||
      (dailyLimit !== null && Math.fround(autoMinRate) > 0 && Number.isFinite(Math.fround(autoMinRate))))
  );
}
