import { chQuery } from "../client";
import { raw } from "../params";
import { flagExposures } from "../schema/flag-exposures";
import { flagMetrics } from "../schema/flag-metrics";

export const flagResultDAO = {
  // Every converter is also a participant, even if its separate exposure
  // has not arrived yet. Both sets are read in one ClickHouse statement.
  countByFlags: async (
    projectId: string,
    flags: Array<{ id: string; primaryMetric: string; measurementVersion: string }>,
  ) =>
    (await chQuery<{
      flagId: string;
      variantKey: string;
      participants: string | number;
      conversions: string | number;
    }>(raw(
      `SELECT flagId, variantKey, uniqExact(userId) AS participants,
              uniqExactIf(userId, converted = 1) AS conversions
         FROM (SELECT flagId, variantKey, userId, toUInt8(0) AS converted
                 FROM ${flagExposures.qualifiedName}
                WHERE projectId = {projectId:String}
                  AND (flagId, measurementVersion) IN arrayZip({ids:Array(String)}, {versions:Array(String)})
               UNION ALL
               SELECT flagId, variantKey, userId, toUInt8(1) AS converted
                 FROM ${flagMetrics.qualifiedName}
                WHERE projectId = {projectId:String}
                  AND (flagId, measurementVersion, metricName) IN arrayZip({ids:Array(String)}, {versions:Array(String)}, {metrics:Array(String)}))
        GROUP BY flagId, variantKey`,
      {
        projectId,
        ids: flags.map((flag) => flag.id),
        versions: flags.map((flag) => flag.measurementVersion),
        metrics: flags.map((flag) => flag.primaryMetric),
      },
    ))).map((row) => ({ ...row, participants: Number(row.participants), conversions: Number(row.conversions) })),
};
