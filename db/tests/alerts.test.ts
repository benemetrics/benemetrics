import { describe, expect, it } from "bun:test";
import { db } from "db";
import { projectDAO } from "db/dao/projects";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { appDAO } from "db/dao/apps";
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
      ...ids
        .slice(0, 201)
        .map((appId) => ({ ...rule, appId, trigger: "threshold" })),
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

describe("alert DAOs", () => {
  it("checks only the requested channel ids in the project", async () => {
    const { id: project } = await projectDAO.create({ name: "p" });
    const { id: other } = await projectDAO.create({ name: "o" });
    const channel = (projectId: string) =>
      alertChannelDAO
        .create({ name: "c", type: "webhook", config: {}, projectId })
        .then((row) => row!);
    const [mine, foreign] = [await channel(project), await channel(other)];

    const found = await alertChannelDAO.findExistingIds(project, [
      mine.id,
      foreign.id,
    ]);
    expect(found.map(({ id }) => id)).toEqual([mine.id]);
  });

  it("records the last trigger time for the UI", async () => {
    const { id: projectId } = await projectDAO.create({ name: "p" });
    const app = (await appDAO.create({
      projectId,
      name: "a",
      platform: "frontend",
    }))!;
    const rule = await alertRuleDAO.create(
      {
        name: "r",
        trigger: "threshold",
        metric: "event_count",
        operator: "gt",
        threshold: 1,
        windowSeconds: 60,
        appId: app.id,
      },
      [],
    );

    const firedAt = new Date().toISOString();
    await alertRuleDAO.recordTriggered(rule.id, firedAt);
    expect((await alertRuleDAO.findById(rule.id))?.lastTriggeredAt).toBe(
      firedAt,
    );
  });
});

const scope = async () => {
  const { id: projectId } = await projectDAO.create({ name: "p" });
  const app = (await appDAO.create({
    projectId,
    name: "a",
    platform: "frontend",
  }))!;
  return { projectId, appId: app.id };
};
const webhook = (projectId: string, name = "hook") =>
  alertChannelDAO
    .create({ name, type: "webhook", config: { url: "http://h/1" }, projectId })
    .then((row) => row!);
const ruleOf = (appId: string, channelIds: string[] = [], name = "r") =>
  alertRuleDAO.create(
    {
      name,
      trigger: "threshold",
      metric: "error_count",
      operator: "gt",
      threshold: 1,
      windowSeconds: 60,
      appId,
    },
    channelIds,
  );

describe("alertChannelDAO", () => {
  it("lets one project hold channels of the same name", async () => {
    const { projectId } = await scope();
    await Promise.all(
      Array.from({ length: 5 }, () => webhook(projectId, "same")),
    );
    expect(
      (await alertChannelDAO.list(projectId, {})).map(({ name }) => name),
    ).toEqual(Array(5).fill("same"));
  });

  it("merges concurrent patches, and replaces the config on a type change", async () => {
    const { projectId } = await scope();
    const { id } = await webhook(projectId);

    await Promise.all([
      alertChannelDAO.update(projectId, id, { name: "renamed" }),
      alertChannelDAO.update(projectId, id, { config: { secret: "s" } }),
    ]);
    expect(await alertChannelDAO.findInProject(projectId, id)).toMatchObject({
      name: "renamed",
      config: { url: "http://h/1", secret: "s" },
    });

    expect(
      await alertChannelDAO.update(projectId, id, {
        type: "slack",
        config: { channel: "#ops" },
      }),
    ).toMatchObject({ type: "slack", config: { channel: "#ops" } });
    expect(
      await alertChannelDAO.update((await scope()).projectId, id, {
        name: "x",
      }),
    ).toBeUndefined();
  });

  it("refuses to delete a rule's only target, and touches no other project's channel", async () => {
    const { projectId, appId } = await scope();
    const sole = await webhook(projectId);
    const spare = await webhook(projectId);
    const rule = await ruleOf(appId, [sole.id], "only sole");
    await ruleOf(appId, [sole.id, spare.id], "both");

    expect(
      await alertChannelDAO.deleteUnlessSoleTarget(
        (await scope()).projectId,
        sole.id,
      ),
    ).toBeUndefined();
    expect(
      await alertChannelDAO.deleteUnlessSoleTarget(projectId, sole.id),
    ).toEqual(["only sole"]);
    await alertRuleDAO.updateMerged(
      appId,
      rule.id,
      () => ({ isEnabled: true }),
      [spare.id],
    );
    expect(
      await alertChannelDAO.deleteUnlessSoleTarget(projectId, sole.id),
    ).toEqual([]);
    expect(
      await alertChannelDAO.findInProject(projectId, sole.id),
    ).toBeUndefined();
    expect((await alertRuleDAO.findById(rule.id))?.channelIds).toEqual([
      spare.id,
    ]);
  });
});

describe("alertRuleDAO", () => {
  it("names a rule's channels, and replaces or clears them on patch", async () => {
    const { projectId, appId } = await scope();
    const first = await webhook(projectId, "a");
    const second = await webhook(projectId, "b");
    const rule = await ruleOf(appId, [first.id]);
    expect(rule).toMatchObject({
      channelIds: [first.id],
      isEnabled: true,
      lastTriggeredAt: null,
    });
    expect(await alertRuleDAO.listPaged({ appId, limit: 1 })).toEqual([
      expect.objectContaining({
        id: rule.id,
        channels: [{ id: first.id, name: "a" }],
      }),
    ]);

    for (const channelIds of [[second.id], []])
      expect(
        (
          await alertRuleDAO.updateMerged(
            appId,
            rule.id,
            () => ({ isEnabled: true }),
            channelIds,
          )
        )?.channelIds,
      ).toEqual(channelIds);
  });

  it("merges concurrent patches onto the latest row, within the rule's app only", async () => {
    const { appId } = await scope();
    const rule = await ruleOf(appId);

    await Promise.all([
      alertRuleDAO.updateMerged(appId, rule.id, () => ({ threshold: 5 })),
      alertRuleDAO.updateMerged(appId, rule.id, () => ({ name: "renamed" })),
    ]);
    expect(await alertRuleDAO.findById(rule.id)).toMatchObject({
      threshold: 5,
      name: "renamed",
    });
    expect(
      await alertRuleDAO.updateMerged((await scope()).appId, rule.id, () => ({
        name: "moved",
      })),
    ).toBeUndefined();
  });

  it("keeps duplicate names, and deletes within the app, twice or not", async () => {
    const { appId } = await scope();
    const first = await ruleOf(appId, [], "dup");
    await ruleOf(appId, [], "dup");

    await alertRuleDAO.delete((await scope()).appId, first.id);
    expect(await alertRuleDAO.findById(first.id)).toBeDefined();
    await alertRuleDAO.delete(appId, first.id);
    await alertRuleDAO.delete(appId, first.id);
    expect(
      (await alertRuleDAO.listPaged({ appId })).map(({ name }) => name),
    ).toEqual(["dup"]);
  });

  it("claims one firing per cooldown", async () => {
    const { appId } = await scope();
    const rule = await ruleOf(appId);
    const at = (offset: number) => new Date(Date.now() + offset).toISOString();

    const claims = await Promise.all(
      Array.from({ length: 3 }, () =>
        alertRuleDAO.claimFiring(rule.id, at(0), at(-3_600_000)),
      ),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await alertRuleDAO.claimFiring(rule.id, at(1), at(-1000))).toBe(
      false,
    );
    // Once the cooldown has passed, the rule fires again.
    expect(await alertRuleDAO.claimFiring(rule.id, at(2), at(1))).toBe(true);
  });

  it("lists an app's enabled rules of one trigger, not another app's", async () => {
    const { appId } = await scope();
    const enabled = await ruleOf(appId);
    const disabled = await ruleOf(appId);
    await alertRuleDAO.updateMerged(appId, disabled.id, () => ({
      isEnabled: false,
    }));
    await alertRuleDAO.create(
      { name: "issue", trigger: "new_issue", appId },
      [],
    );
    await ruleOf((await scope()).appId);

    expect(
      (await alertRuleDAO.listEnabled(appId, "threshold")).map(({ id }) => id),
    ).toEqual([enabled.id]);
  });
});
