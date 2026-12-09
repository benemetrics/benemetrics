import { chInsert, chQuery } from "../client";
import { raw } from "../params";
import { flagMetrics } from "../schema/flag-metrics";
import type { FlagMetricEvent } from "../schema/flag-metrics";

export interface VariantCount {
  variantKey: string;
  count: number;
}

export interface FlagMetricCount extends VariantCount {
  flagId: string;
  metricName: string;
}

export const flagMetricDAO = {
  // A conversion is a distinct user: repeated track calls for the same user
  // must not inflate the conversion rate above 100%.
  record: (event: FlagMetricEvent): Promise<void> =>
    chInsert(flagMetrics, [event]),

  countByFlags: async (
    projectId: string,
    flagIds: string[],
  ): Promise<FlagMetricCount[]> => {
    if (flagIds.length === 0) return [];
    return (
      await chQuery<{
        flagId: string;
        variantKey: string;
        metricName: string;
        count: string | number;
      }>(
        raw(
          `SELECT flagId AS "flagId", variantKey AS "variantKey", metricName AS "metricName",
                countDistinct(userId) AS count
           FROM ${flagMetrics.qualifiedName}
          WHERE projectId = {projectId:String}
            AND flagId IN {flagIds:Array(String)}
          GROUP BY flagId, variantKey, metricName`,
          { projectId, flagIds },
        ),
      )
    ).map((row) => ({
      flagId: row.flagId,
      variantKey: row.variantKey,
      metricName: row.metricName,
      count: Number(row.count),
    }));
  },
};
