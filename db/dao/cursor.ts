// The id is a uuidv7, which is time-ordered, so ordering by id is the same
// as ordering by creation time — there is no separate createdAt column.

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 200;

export function cursorLimit(raw?: number): number {
  return Math.min(Math.max(raw ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
}

/**
 * Every page of a read capped at MAX_LIMIT in id order (`read(after)`
 * returns the rows after that id), until a page comes back short.
 */
export async function* pages<T extends { id: string }>(
  read: (after?: string) => Promise<T[]>,
): AsyncGenerator<T[]> {
  for (let after: string | undefined; ;) {
    const page = await read(after);
    if (page.length > 0) yield page;
    if (page.length < MAX_LIMIT) return;
    after = page.at(-1)!.id;
  }
}
