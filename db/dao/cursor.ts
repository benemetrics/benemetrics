// The id is a uuidv7, which is time-ordered, so ordering by id is the same
// as ordering by creation time — there is no separate createdAt column.

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 200;

export function cursorLimit(raw?: number): number {
  return Math.min(Math.max(raw ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
}
