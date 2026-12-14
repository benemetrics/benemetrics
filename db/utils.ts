export const whereNotNull = <T extends unknown[], R>(
  operator: (...values: T) => R,
  ...values: T
): R | undefined => {
  if (values.filter(Boolean).length !== values.length) return undefined;
  return operator(...values);
};

export function requiredRow<T>(row: T | undefined): T {
  if (row === undefined) throw new Error("Expected a database row");
  return row;
}
