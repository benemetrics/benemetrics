export const platforms = ["frontend", "backend", "mobile", "service", "ai"] as const;
export type Platform = (typeof platforms)[number];

export const originOf = (value: string) => {
  if (!URL.canParse(value)) return null;
  const { protocol, origin } = new URL(value);
  return protocol === "http:" || protocol === "https:" ? origin : null;
};
