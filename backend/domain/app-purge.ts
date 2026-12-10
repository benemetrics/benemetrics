// How long a deleted app's or project's stored data waits for its purge (the
// `app.purge` job): an hour, or APP_PURGE_DELAY_MS, read on each delete.
export const purgeDelayMs = () =>
  Number(process.env.APP_PURGE_DELAY_MS ?? 3_600_000);
