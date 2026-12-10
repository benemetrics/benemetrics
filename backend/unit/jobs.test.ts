import { describe, expect, it, spyOn } from "bun:test";
import { appDAO } from "db/dao/apps";
import { projectDAO } from "db/dao/projects";
import { sourceMapDAO } from "db/dao/source-maps";
import { retentionDAO } from "clickhouse";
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

describe("project delete job", () => {
  it("deletes the apps one at a time, forgetting each one's keys", async () => {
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
    const next = spyOn(appDAO, "deleteNext").mockResolvedValue(undefined);

    await jobHandlers["project.delete"]({ projectId }, claim());

    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe("app delete job", () => {
  it("deletes the issues and source maps a page at a time, then the bodies", async () => {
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
