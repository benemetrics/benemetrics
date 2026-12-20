import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import { appDAO } from "db/dao/apps";
import { projectDAO } from "db/dao/projects";
import { featureFlagDAO } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { sourceMapDAO } from "db/dao/source-maps";
import { issueDAO } from "db/dao/issues";
import { issueSuggestionDAO } from "db/dao/ai/suggestions";
import { eventsDAO, issueEventsDAO, retentionDAO } from "clickhouse";
import * as ai from "../ai";
import { aiConnectionDAO } from "db/dao/ai/connection";

const connection = { baseUrl: "https://ai.test/v1", model: "m", apiKey: null };
import * as cache from "../cache";
import * as objectStore from "../object-store";
import * as ingest from "../domain/ingest";
import { jobHandlers } from "../jobs/handlers";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const appId = "0190f5a0-0000-7000-8000-0000000000a1";
// A fresh claim, as the queue hands it to a job.
const claim = () => ({ id: "job", attempts: 1, cursor: null as string | null });
// A DAO call that answers each value in turn, then the last one.
const pages = <T>(...values: T[]) => {
  let call = 0;
  return () => Promise.resolve(values[Math.min(call++, values.length - 1)]!);
};

// The project's flags, segments and channels, each table emptied by then.
const noChildren = () =>
  [featureFlagDAO, segmentDAO, alertChannelDAO].map((dao) =>
    spyOn(dao, "deleteByProject").mockResolvedValue([]),
  );

describe("project delete job", () => {
  it("deletes the flags, segments and channels a page at a time, then the apps", async () => {
    const order: string[] = [];
    spyOn(projectDAO, "deleteInactive").mockImplementation((async () => { order.push("project"); }) as never);
    for (const [name, dao] of [
      ["flags", featureFlagDAO],
      ["segments", segmentDAO],
      ["channels", alertChannelDAO],
    ] as const) {
      const page = pages([{ id: "1" }], []);
      spyOn(dao, "deleteByProject").mockImplementation((id) => {
        expect(id).toBe(projectId);
        order.push(name);
        return page() as never;
      });
    }
    spyOn(appDAO, "deleteNext").mockImplementation(async () => {
      order.push("apps");
      return { cursor: null, publicKey: null, tokenHash: null };
    });

    await jobHandlers["project.delete"]({ projectId }, claim());

    // Each table until a page comes back empty, the apps last.
    expect(order).toEqual([
      "flags",
      "flags",
      "segments",
      "segments",
      "channels",
      "channels",
      "apps",
      "project",
    ]);
  });

  it("deletes the apps one at a time, forgetting each one's keys", async () => {
    noChildren();
    spyOn(projectDAO, "deleteInactive").mockResolvedValue(undefined as never);
    const next = spyOn(appDAO, "deleteNext").mockImplementation(
      pages(
        { cursor: appId, publicKey: "key", tokenHash: "hash" },
        { cursor: null, publicKey: null, tokenHash: null },
      ) as never,
    );
    const forget = spyOn(cache, "forget");
    const job = claim();

    await jobHandlers["project.delete"]({ projectId }, job);

    expect(next).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenCalledWith(projectId, job);
    expect(job.cursor).toBe(appId);
    // The route retired the scopes: only the app's own keys.
    expect(forget).toHaveBeenCalledWith(
      cache.keys.apps.byPublicKey("key"),
      cache.keys.apps.byToken("hash"),
    );
  });

  it("stops once another worker holds the job", async () => {
    noChildren();
    spyOn(projectDAO, "deleteInactive").mockResolvedValue(undefined as never);
    const next = spyOn(appDAO, "deleteNext").mockResolvedValue(undefined);

    await jobHandlers["project.delete"]({ projectId }, claim());

    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe("app delete job", () => {
  it("deletes the issues and source maps a page at a time, then the bodies", async () => {
    const deleteApp = spyOn(appDAO, "deleteInactive").mockResolvedValue([]);
    const issues = spyOn(appDAO, "deleteIssues").mockImplementation(
      pages([{ id: "1" }], [{ id: "2" }], []) as never,
    );
    const maps = spyOn(sourceMapDAO, "deleteByApp").mockImplementation(
      pages([{ id: "3" }], []) as never,
    );
    const deleteObjects = spyOn(
      objectStore,
      "deleteObjects",
    ).mockResolvedValue();

    await jobHandlers["app.delete"]({ appId }, claim());

    expect(issues).toHaveBeenCalledTimes(3);
    expect(maps).toHaveBeenCalledTimes(2);
    expect(deleteObjects).toHaveBeenCalledWith(`sourcemaps/${appId}/`);
    expect(deleteApp).toHaveBeenCalledWith(appId);
  });
});

describe("project duplicate job", () => {
  it("copies page after page, moving the cursor, until none is left", async () => {
    const copy = spyOn(projectDAO, "copyApps").mockImplementation(
      pages<string | undefined>("a", "b", undefined),
    );
    const job = claim();

    await jobHandlers["project.duplicate"](
      { sourceId: projectId, projectId: appId },
      job,
    );

    expect(copy).toHaveBeenCalledTimes(3);
    expect(job.cursor).toBe("b");
  });
});

describe("purge job", () => {
  it("purges a whole project", async () => {
    const purge = spyOn(retentionDAO, "purgeProject").mockResolvedValue();
    const replays = spyOn(ingest, "purgeReplays").mockResolvedValue();

    await jobHandlers["app.purge"]({ projectId }, claim());

    expect(purge).toHaveBeenCalledWith(projectId);
    expect(replays).toHaveBeenCalledWith(projectId);
  });

  it("purges a deleted app's data", async () => {
    const purge = spyOn(retentionDAO, "purgeApp").mockResolvedValue();
    const replays = spyOn(ingest, "purgeReplays").mockResolvedValue();

    await jobHandlers["app.purge"]({ projectId, appId }, claim());

    expect(purge).toHaveBeenCalledWith(projectId, appId);
    expect(replays).toHaveBeenCalledWith(projectId, appId);
  });
});

describe("issue suggest job", () => {
  const issueId = "0190f5a0-0000-7000-8000-0000000000e1";
  const envelopeItems = JSON.stringify([
    {
      header: { type: "event" },
      payload: { exception: { values: [{ type: "TypeError", value: "boom" }] } },
    },
  ]);
  beforeEach(() => {
    spyOn(issueSuggestionDAO, "find").mockResolvedValue({ text: null, model: null, createdAt: "" });
  });
  const load = () => {
    spyOn(issueDAO, "findById").mockResolvedValue({ fingerprint: "fp" } as never);
    spyOn(issueEventsDAO, "latestEnvelope").mockResolvedValue({ messageId: "envelope-1", projectId, culprit: "src/a.ts" });
    spyOn(eventsDAO, "findById").mockResolvedValue({ envelopeItems } as never);
  };

  it("loads the latest event, asks the model once and fills the row", async () => {
    load();
    spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(connection);
    const complete = spyOn(ai, "complete").mockResolvedValue("add a null check");
    const fill = spyOn(issueSuggestionDAO, "fill").mockResolvedValue();

    await jobHandlers["issue.suggest"]({ appId, issueId }, claim());

    expect(issueEventsDAO.latestEnvelope).toHaveBeenCalledWith(appId, "fp");
    expect(eventsDAO.findById).toHaveBeenCalledWith("envelope-1", projectId, appId);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0]![0]).toBe(connection);
    expect(complete.mock.calls[0]![2]).toContain("TypeError");
    expect(fill).toHaveBeenCalledWith(issueId, "add a null check", "m", claim());
  });

  it("fails and keeps the pending row while attempts remain, so the queue retries", async () => {
    load();
    spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(connection);
    spyOn(ai, "complete").mockRejectedValue(new ai.AiError("down"));
    const drop = spyOn(issueSuggestionDAO, "fail").mockResolvedValue();
    const fill = spyOn(issueSuggestionDAO, "fill").mockResolvedValue();

    await expect(
      jobHandlers["issue.suggest"]({ appId, issueId }, { ...claim(), attempts: 3 }),
    ).rejects.toBeInstanceOf(ai.AiError);

    expect(drop).not.toHaveBeenCalled();
    expect(fill).not.toHaveBeenCalled();
  });

  it("gives up on its fourth claim: drops the row and does not ask the model", async () => {
    load();
    spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(connection);
    const complete = spyOn(ai, "complete");
    const drop = spyOn(issueSuggestionDAO, "fail").mockResolvedValue();

    await jobHandlers["issue.suggest"]({ appId, issueId }, { ...claim(), attempts: 4 });

    expect(drop).toHaveBeenCalledWith(issueId, { ...claim(), attempts: 4 });
    expect(complete).not.toHaveBeenCalled();
  });

  it("drops the row when the issue or its latest event is gone", async () => {
    spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(connection);
    const complete = spyOn(ai, "complete");
    const drop = spyOn(issueSuggestionDAO, "fail").mockResolvedValue();
    spyOn(issueDAO, "findById").mockResolvedValue(undefined);
    await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
    spyOn(issueDAO, "findById").mockResolvedValue({ fingerprint: "fp" } as never);
    spyOn(issueEventsDAO, "latestEnvelope").mockResolvedValue(undefined);
    await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
    spyOn(issueEventsDAO, "latestEnvelope").mockResolvedValue({ messageId: "envelope-1", projectId, culprit: "" });
    spyOn(eventsDAO, "findById").mockResolvedValue(undefined);
    await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
    expect(drop).toHaveBeenCalledTimes(3);
    expect(complete).not.toHaveBeenCalled();
  });
});
