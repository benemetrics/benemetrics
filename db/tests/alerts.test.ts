import { describe, expect, it } from "bun:test";
import { db } from "db";
import { projectDAO } from "db/dao/projects";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { apps } from "db/schema/apps";
import { alertRules } from "db/schema/alerts";

describe("alertRuleDAO.listThresholdApps", () => {
  it("lists each app with an enabled threshold rule once, 200 at a time", async () => {
    const { id: projectId } = await projectDAO.create({ name: "p" });
    const ids = (
      await db
        .insert(apps)
        .values(
          Array.from({ length: 202 }, (_, i) => ({
            projectId,
            name: `a${i}`,
            platform: "service" as const,
          })),
        )
        .returning({ id: apps.id })
    ).map(({ id }) => id);
    const rule = {
      name: "r",
      metric: "error_count",
      operator: ">",
      threshold: 1,
      windowSeconds: 60,
    };
    await db.insert(alertRules).values([
      // Two rules on the first app: still listed once.
      ...ids.slice(0, 201).map((appId) => ({ ...rule, appId, trigger: "threshold" })),
      { ...rule, appId: ids[0]!, trigger: "threshold" },
      // A disabled rule and another trigger list nothing.
      { ...rule, appId: ids[201]!, trigger: "threshold", isEnabled: false },
      { ...rule, appId: ids[201]!, trigger: "new_issue" },
    ]);

    const first = await alertRuleDAO.listThresholdApps();
    expect(first).toHaveLength(200);
    const second = await alertRuleDAO.listThresholdApps(first.at(-1)!.appId);
    expect([...first, ...second]).toEqual(
      ids.slice(0, 201).map((appId) => ({ appId, projectId })),
    );
    expect(await alertRuleDAO.listThresholdApps(second.at(-1)!.appId)).toEqual(
      [],
    );
  });
});
