import { chQuery } from "../client";
import { raw } from "../params";
import { flagExposures } from "../schema/flag-exposures";
import { flagMetrics } from "../schema/flag-metrics";

export const flagResultDAO = {
  // Participants and conversions for several flags in one query; each flag
  // counts conversions on its own primary metric. Distinct users, as in the
  // single-flag counts.
  countByFlags: async (
    projectId: string,
    flags: Array<{ id: string; primaryMetric: string }>,
  ) =>
    (
      await chQuery<{
        flagId: string;
        variantKey: string;
        kind: "participants" | "conversions";
        count: string | number;
      }>(
        raw(
          `SELECT flagId, variantKey, 'participants' AS kind, countDistinct(userId) AS count
           FROM ${flagExposures.qualifiedName}
          WHERE projectId = {projectId:String} AND flagId IN {ids:Array(String)}
          GROUP BY flagId, variantKey
          UNION ALL
          SELECT flagId, variantKey, 'conversions' AS kind, countDistinct(userId) AS count
           FROM ${flagMetrics.qualifiedName}
          WHERE projectId = {projectId:String}
            AND (flagId, metricName) IN arrayZip({ids:Array(String)}, {metrics:Array(String)})
          GROUP BY flagId, variantKey`,
          {
            projectId,
            ids: flags.map((flag) => flag.id),
            metrics: flags.map((flag) => flag.primaryMetric),
          },
        ),
      )
    ).map((row) => ({ ...row, count: Number(row.count) })),
};
