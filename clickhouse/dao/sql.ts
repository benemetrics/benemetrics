import { chUserQuery } from "../client";

export const userSqlDAO = {
  async run(scope: { projectId: string; appId: string }, sql: string) {
    const { data, meta } = await chUserQuery(scope, sql);
    return {
      columns: (meta ?? []).map(({ name, type }) => ({ name, type })),
      rows: data.slice(0, 200),
      truncated: data.length > 200,
    };
  },
};
