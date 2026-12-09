import { chQuery } from "../client";
import { raw } from "../params";
import { flagMetrics } from "../schema/flag-metrics";

// Writes go through NATS (TOPICS.FLAG_METRICS), not this DAO.
export const flagMetricDAO = {
  // A conversion is a distinct user: repeated track calls for the same user
  // must not inflate the conversion rate above 100%.
  countByFlag: async (projectId: string, flagId: string, metricName: string) =>
    (
      await chQuery<{ variantKey: string; count: string | number }>(
        raw(
          `SELECT variantKey AS "variantKey", countDistinct(userId) AS count
           FROM ${flagMetrics.qualifiedName}
          WHERE projectId = {projectId:String} AND flagId = {flagId:String}
            AND metricName = {metricName:String}
          GROUP BY variantKey`,
          { projectId, flagId, metricName },
        ),
      )
    ).map((row) => ({ variantKey: row.variantKey, count: Number(row.count) })),
};
