import { chInsert, chQuery } from "../client";
import { raw } from "../params";
import { flagExposures } from "../schema/flag-exposures";
import type { FlagExposureEvent } from "../schema/flag-exposures";
import type { VariantCount } from "./flag-metrics";

export const flagExposureDAO = {
  record: async (events: FlagExposureEvent[]): Promise<void> => {
    if (events.length > 0) await chInsert(flagExposures, events);
  },

  countByFlags: async (
    projectId: string,
    flagIds: string[],
  ): Promise<Array<VariantCount & { flagId: string }>> => {
    if (flagIds.length === 0) return [];
    return (
      await chQuery<{
        flagId: string;
        variantKey: string;
        count: string | number;
      }>(
        raw(
          `SELECT flagId AS "flagId", variantKey AS "variantKey",
                countDistinct(userId) AS count
           FROM ${flagExposures.qualifiedName}
          WHERE projectId = {projectId:String}
            AND flagId IN {flagIds:Array(String)}
          GROUP BY flagId, variantKey`,
          { projectId, flagIds },
        ),
      )
    ).map((row) => ({
      flagId: row.flagId,
      variantKey: row.variantKey,
      count: Number(row.count),
    }));
  },
};
