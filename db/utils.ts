export const whereNotNull = <T extends unknown[], R>(
  operator: (...values: T) => R,
  ...values: T
): R | undefined => {
  if (values.filter(Boolean).length !== values.length) return undefined;
  return operator(...values);
};

export function one<T>(rows: T[]): T {
  return rows[0]!;
}
