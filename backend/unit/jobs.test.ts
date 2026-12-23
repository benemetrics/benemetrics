import {
  beforeEach, describe, expect, it,
  spyOn, mock,
} from "bun:test";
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
import { appAiSettingsDAO } from "db/dao/ai/settings";
import * as sourceMaps from "../source-maps";
import { natsStream } from "../nats";

const connection = { baseUrl: "https://ai.test/v1", model: "m", apiKey: null };
import * as cache from "../cache";
import * as objectStore from "../object-store";
import * as replayStorage from "../domain/replays";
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
  it("deletes the flags, segments and channels a page at a time, then the apps one at a time forgetting each one's keys, and stops once another worker holds the job", async () => {
    {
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
    }
    {
      mock.clearAllMocks();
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
    }
    {
      mock.clearAllMocks();
      noChildren();
      spyOn(projectDAO, "deleteInactive").mockResolvedValue(undefined as never);
      const next = spyOn(appDAO, "deleteNext").mockResolvedValue(undefined);

      await jobHandlers["project.delete"]({ projectId }, claim());

      expect(next).toHaveBeenCalledTimes(1);
    }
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
  it("purges a whole project and a deleted app's data", async () => {
    {
      const purge = spyOn(retentionDAO, "purgeProject").mockResolvedValue();
      const replays = spyOn(replayStorage, "purgeReplays").mockResolvedValue();

      await jobHandlers["app.purge"]({ projectId }, claim());

      expect(purge).toHaveBeenCalledWith(projectId);
      expect(replays).toHaveBeenCalledWith(projectId);
    }
    {
      mock.clearAllMocks();
      const purge = spyOn(retentionDAO, "purgeApp").mockResolvedValue();
      const replays = spyOn(replayStorage, "purgeReplays").mockResolvedValue();

      await jobHandlers["app.purge"]({ projectId, appId }, claim());

      expect(purge).toHaveBeenCalledWith(projectId, appId);
      expect(replays).toHaveBeenCalledWith(projectId, appId);
    }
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
    spyOn(issueSuggestionDAO, "find").mockResolvedValue({ text: null, model: null, refs: null, commit: null, error: null, failed: false, createdAt: "", generationId: "" });
    spyOn(appAiSettingsDAO, "find").mockResolvedValue({ dailyLimit: null, autoMinRate: null, sendSource: true });
  });
  const load = () => {
    spyOn(appDAO, "findById").mockResolvedValue({ name: "shop" } as never);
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
    expect(fill).toHaveBeenCalledWith(issueId, "add a null check", "m", null, null, claim());
  });

  it("names the app, the issue, the attempt and who asked, or the sweeper when nobody did", async () => {
    load();
    spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(connection);
    const complete = spyOn(ai, "complete").mockResolvedValue("fix");
    spyOn(issueSuggestionDAO, "fill").mockResolvedValue();

    await jobHandlers["issue.suggest"]({ appId, issueId, requestedBy: "u1" }, claim());
    await jobHandlers["issue.suggest"]({ appId, issueId }, claim());

    expect(complete.mock.calls[0]![4]).toEqual({
      id: "job",
      appId,
      issueId,
      attempt: 1,
      source: "shop",
      userId: "u1",
    });
    expect(complete.mock.calls[1]![4]).toMatchObject({ userId: "sweeper" });
  });

  it("fails and keeps the pending row while attempts remain so the queue retries, records a generic reason for an error that is not the AI endpoint's, rethrows the original error when recording fails too, and does nothing for a row that already failed", async () => {
    {
      load();
      spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(connection);
      spyOn(ai, "complete").mockRejectedValue(new ai.AiError("down"));
      const drop = spyOn(issueSuggestionDAO, "fail").mockResolvedValue();
      const fill = spyOn(issueSuggestionDAO, "fill").mockResolvedValue();
      const note = spyOn(issueSuggestionDAO, "noteError").mockResolvedValue();

      await expect(
        jobHandlers["issue.suggest"]({ appId, issueId }, { ...claim(), attempts: 3 }),
      ).rejects.toBeInstanceOf(ai.AiError);

      expect(drop).not.toHaveBeenCalled();
      expect(fill).not.toHaveBeenCalled();
      expect(note).toHaveBeenCalledWith(issueId, "down", { ...claim(), attempts: 3 });
    }
    {
      mock.clearAllMocks();
      load();
      spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(connection);
      spyOn(ai, "complete").mockRejectedValue(new Error("password=hunter2 refused"));
      const note = spyOn(issueSuggestionDAO, "noteError").mockResolvedValue();
      await expect(jobHandlers["issue.suggest"]({ appId, issueId }, claim())).rejects.toThrow("hunter2");
      expect(note).toHaveBeenCalledWith(issueId, "Unexpected error", claim());
    }
    {
      mock.clearAllMocks();
      load();
      spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(connection);
      spyOn(ai, "complete").mockRejectedValue(new ai.AiError("down"));
      spyOn(issueSuggestionDAO, "noteError").mockRejectedValue(new Error("db down"));
      await expect(jobHandlers["issue.suggest"]({ appId, issueId }, claim())).rejects.toThrow("down");
    }
    {
      mock.clearAllMocks();
      load();
      spyOn(issueSuggestionDAO, "find").mockResolvedValue({ text: null, model: null, refs: null, commit: null, error: "x", failed: true, createdAt: "", generationId: "" });
      const complete = spyOn(ai, "complete");
      await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
      expect(complete).not.toHaveBeenCalled();
    }
  });

  it("gives up on its fourth claim without asking the model, and drops the row when the issue or its latest event is gone", async () => {
    {
      load();
      spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(connection);
      const complete = spyOn(ai, "complete");
      const drop = spyOn(issueSuggestionDAO, "fail").mockResolvedValue();

      await jobHandlers["issue.suggest"]({ appId, issueId }, { ...claim(), attempts: 4 });

      expect(drop).toHaveBeenCalledWith(issueId, { ...claim(), attempts: 4 });
      expect(complete).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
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
      expect(drop.mock.calls.every(([, , reason]) => typeof reason === "string")).toBe(true);
      expect(complete).not.toHaveBeenCalled();
    }
  });
});

describe("issue suggest job with source code", () => {
  const issueId = "0190f5a0-0000-7000-8000-0000000000e1";
  const checksum = "a".repeat(64);
  const file = "function boom() {\n  throw new Error('x');\n}";
  const eventWith = (release: string) =>
    JSON.stringify([
      {
        header: { type: "event" },
        payload: {
          release,
          exception: {
            values: [
              {
                type: "TypeError",
                value: "boom",
                stacktrace: {
                  frames: [{ filename: "src/a.ts", function: "boom", lineno: 2, in_app: true, sources_checksum: checksum }],
                },
              },
            ],
          },
        },
      },
    ]);
  const arrange = (release = "1.2.3", sendSource = true) => {
    spyOn(issueSuggestionDAO, "find").mockResolvedValue({ text: null, model: null, refs: null, commit: null, error: null, failed: false, createdAt: "", generationId: "" });
    spyOn(appAiSettingsDAO, "find").mockResolvedValue({ dailyLimit: null, autoMinRate: null, sendSource });
    spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(connection);
    spyOn(appDAO, "findById").mockResolvedValue({ name: "shop" } as never);
    spyOn(issueDAO, "findById").mockResolvedValue({ fingerprint: "fp" } as never);
    spyOn(issueEventsDAO, "latestEnvelope").mockResolvedValue({ messageId: "envelope-1", projectId, culprit: "src/a.ts" });
    spyOn(eventsDAO, "findById").mockResolvedValue({ envelopeItems: eventWith(release) } as never);
    return {
      load: spyOn(sourceMaps, "loadSources").mockResolvedValue({ "src/a.ts": file }),
      complete: spyOn(ai, "complete").mockResolvedValue("fix"),
      fill: spyOn(issueSuggestionDAO, "fill").mockResolvedValue(),
      fail: spyOn(issueSuggestionDAO, "fail").mockResolvedValue(),
    };
  };

  it("loads the blobs named on the frames, builds the context and fills text, refs and commit", async () => {
    const { load, complete, fill } = arrange("0123abc");
    await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
    expect(load).toHaveBeenCalledWith(appId, [checksum]);
    expect(complete.mock.calls[0]![2]).toContain("throw new Error('x')");
    expect(complete.mock.calls[0]![1]).toContain("unified diff");
    expect(fill).toHaveBeenCalledWith(issueId, "fix", "m", [{ path: "src/a.ts", from: 1, to: 3 }], "0123abc", claim());
  });

  it("resolves the frames the event kept minified with the release's current maps before building the prompt", async () => {
    const { load, complete, fill } = arrange("0123abc");
    const minified = JSON.stringify([
      {
        header: { type: "event" },
        payload: {
          release: "0123abc",
          exception: { values: [{ type: "TypeError", value: "boom", stacktrace: { frames: [{ filename: "app.js", lineno: 1, colno: 40, in_app: true }] } }] },
        },
      },
    ]);
    spyOn(eventsDAO, "findById").mockResolvedValue({ envelopeItems: minified } as never);
    const symbolicate = spyOn(sourceMaps, "symbolicateFrames").mockImplementation((async (_app: string, payload: any) => {
      Object.assign(payload.exception.values[0].stacktrace.frames[0], { filename: "src/a.ts", lineno: 2, colno: 3, function: "boom", sources_checksum: checksum });
    }) as never);
    await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
    expect(symbolicate).toHaveBeenCalledWith(appId, expect.objectContaining({ release: "0123abc" }), true);
    expect(load).toHaveBeenCalledWith(appId, [checksum]);
    expect(complete.mock.calls[0]![2]).toContain("src/a.ts:2");
    expect(complete.mock.calls[0]![2]).toContain("throw new Error('x')");
    expect(fill.mock.calls[0]![3]).toEqual([{ path: "src/a.ts", from: 1, to: 3 }]);
  });

  it("goes on without code when resolving the frames fails", async () => {
    const { complete, fill } = arrange();
    spyOn(sourceMaps, "symbolicateFrames").mockRejectedValue(new Error("object store down"));
    spyOn(console, "error").mockImplementation(() => undefined);
    await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
    expect(complete).toHaveBeenCalledTimes(1);
    expect(fill).toHaveBeenCalledTimes(1);
  });

  it("stores the event release as the commit only when it looks like a SHA", async () => {
    for (const [release, commit] of [["1.2.3", null], ["v1.0.0", null], ["ABCDEF1", "ABCDEF1"], ["a".repeat(41), null], ["abcdef", null]] as const) {
      const { fill } = arrange(release);
      await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
      expect(fill.mock.calls[0]![4]).toBe(commit);
      fill.mockRestore();
    }
  });

  it("with the switch off sends the no-code prompt and loads no blobs, reading the switch at run time", async () => {
    const { load, complete, fill } = arrange("1.2.3", false);
    await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
    expect(appAiSettingsDAO.find).toHaveBeenCalledWith(appId);
    expect(load).not.toHaveBeenCalled();
    expect(complete.mock.calls[0]![2]).not.toContain("CODE");
    expect(complete.mock.calls[0]![1]).not.toContain("unified diff");
    expect(fill).toHaveBeenCalledWith(issueId, "fix", "m", null, null, claim());
  });

  it("streams the answer's pieces to the suggestion's live subject, flushing before filling and before rethrowing a failed attempt", async () => {
    {
      const { complete, fill } = arrange();
      const order: string[] = [];
      const publish = spyOn(natsStream, "publish").mockImplementation((async () => void order.push("publish")) as never);
      complete.mockImplementation(async (_c, _s, _u, onDelta) => {
        onDelta?.("Use a ");
        onDelta?.("guard.");
        return "Use a guard.";
      });
      fill.mockImplementation(async () => void order.push("fill"));
      await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
      expect(order).toEqual(["publish", "fill"]);
      expect(publish.mock.calls[0]![0]).toBe(`benemetrics.live.suggestions.${appId}.${issueId}`);
      expect(JSON.parse(String(publish.mock.calls[0]![1]))).toMatchObject({ generationId: "job", attempt: 1, offset: 0, text: "Use a guard." });
    }
    {
      mock.clearAllMocks();
      const { complete } = arrange();
      const publish = spyOn(natsStream, "publish").mockResolvedValue(undefined as never);
      complete.mockImplementation(async (_c, _s, _u, onDelta) => {
        onDelta?.("half");
        throw new ai.AiError("cut off");
      });
      spyOn(issueSuggestionDAO, "noteError").mockResolvedValue();
      await expect(jobHandlers["issue.suggest"]({ appId, issueId }, claim())).rejects.toThrow("cut off");
      expect(publish).toHaveBeenCalledTimes(1);
    }
  });

  it("degrades to the no-code prompt when a blob is missing, and a removed AI connection fails the row with a reason, loading nothing", async () => {
    {
      const { load, complete, fill } = arrange();
      load.mockResolvedValue({});
      await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
      expect(complete.mock.calls[0]![2]).not.toContain("CODE");
      expect(fill).toHaveBeenCalledWith(issueId, "fix", "m", null, null, claim());
    }
    {
      mock.clearAllMocks();
      const { load, complete, fail } = arrange();
      spyOn(aiConnectionDAO, "findWithKey").mockResolvedValue(undefined);
      await jobHandlers["issue.suggest"]({ appId, issueId }, claim());
      expect(fail).toHaveBeenCalledWith(issueId, claim(), "AI is not configured");
      expect(load).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    }
  });
});

