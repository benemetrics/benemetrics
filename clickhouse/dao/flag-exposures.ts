import { chQuery } from "../client";
import { raw } from "../params";
import { flagExposures } from "../schema/flag-exposures";

// Writes go through NATS (TOPICS.FLAG_EXPOSURES), not this DAO.
export const flagExposureDAO = {
  countByFlag: async (projectId: string, flagId: string) =>
    (
      await chQuery<{ variantKey: string; count: string | number }>(
        raw(
          `SELECT variantKey AS "variantKey", countDistinct(userId) AS count
           FROM ${flagExposures.qualifiedName}
          WHERE projectId = {projectId:String} AND flagId = {flagId:String}
          GROUP BY variantKey`,
          { projectId, flagId },
        ),
      )
    ).map((row) => ({ variantKey: row.variantKey, count: Number(row.count) })),
};
