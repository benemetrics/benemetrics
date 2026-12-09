import { describe, expect, it, spyOn } from "bun:test";
import { appDAO } from "db/dao/apps";
import { projectDAO } from "db/dao/projects";
import { sourceMapDAO } from "db/dao/source-maps";
import { retentionDAO } from "clickhouse";
import { natsStream, TOPICS } from "../nats";
import * as cache from "../cache";
import * as objectStore from "../object-store";
import * as ingest from "../domain/ingest";
import {
  handleAppDelete,
  handleAppPurge,
  handleProjectDelete,
  handleProjectDuplicate,
} from "../consumer";
import { message } from "./helpers";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const appId = "0190f5a0-0000-7000-8000-0000000000a1";
const keys = { id: appId, publicKey: "key", tokenHash: "hash" };
const publish = () =>
  spyOn(natsStream, "publish").mockResolvedValue({} as never);
// A DAO call that answers each value in turn, then the last one.
const pages = <T>(...values: T[]) => {
  let call = 0;
  return () => Promise.resolve(values[Math.min(call++, values.length - 1)]!);
};

describe("project delete job", () => {
  it("does nothing for a delete that rolled back", async () => {
    spyOn(projectDAO, "exists").mockResolvedValue(true);
    const list = spyOn(appDAO, "listByProject");
    const job = message({ projectId, purge: true });

    await handleProjectDelete(job);

    expect(job.ack).toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it("queues the purge, then each app's delete before deleting it", async () => {
    spyOn(projectDAO, "exists").mockResolvedValue(false);
    spyOn(appDAO, "listByProject").mockImplementation(
      pages([{ id: appId }], []) as never,
    );
    const order: string[] = [];
    spyOn(natsStream, "publish").mockImplementation((async (
      subject: string,
    ) => {
      order.push(subject);
      return {};
    }) as never);
    spyOn(appDAO, "delete").mockImplementation((async () => {
      order.push("delete");
      return [keys];
    }) as never);
    const forget = spyOn(cache, "forget");
    const job = message({ projectId, purge: true });

    await handleProjectDelete(job);

    expect(order).toEqual([
      TOPICS.APP_PURGE,
      TOPICS.APP_DELETE,
      "delete",
    ]);
    // The route retired the scopes: only the app's own keys.
    expect(forget).toHaveBeenCalledWith(
      cache.keys.apps.byPublicKey("key"),
      cache.keys.apps.byToken("hash"),
    );
    expect(job.working).toHaveBeenCalledTimes(1);
    expect(job.ack).toHaveBeenCalled();
  });

  it("retries in 5 s after a failure", async () => {
    spyOn(projectDAO, "exists").mockRejectedValue(new Error("down"));
    const job = message({ projectId, purge: false });

    await handleProjectDelete(job);

    expect(job.nak).toHaveBeenCalledWith(5_000);
    expect(job.ack).not.toHaveBeenCalled();
  });

  it("drops a message that does not parse", async () => {
    const job = message("not json");

    await handleProjectDelete(job);

    expect(job.ack).toHaveBeenCalled();
  });
});

describe("app delete job", () => {
  it("deletes the issues and source maps a page at a time, then the bodies", async () => {
    spyOn(appDAO, "delete").mockResolvedValue([]);
    spyOn(appDAO, "findById").mockResolvedValue(undefined);
    spyOn(appDAO, "deleteIssues").mockImplementation(
      pages([{ id: "1" }], [{ id: "2" }], []) as never,
    );
    spyOn(sourceMapDAO, "deleteByApp").mockImplementation(
      pages([{ id: "3" }], []) as never,
    );
    const deleteObjects = spyOn(objectStore, "deleteObjects").mockResolvedValue();
    const queued = publish();
    const job = message({ projectId, appId, purge: true });

    await handleAppDelete(job);

    expect(job.working).toHaveBeenCalledTimes(3);
    expect(deleteObjects).toHaveBeenCalledWith(`sourcemaps/${appId}/`);
    expect(queued.mock.calls[0]![0]).toBe(TOPICS.APP_PURGE);
    expect(job.ack).toHaveBeenCalled();
  });

  it("deletes the row a failed route left, and retires its access", async () => {
    const remove = spyOn(appDAO, "delete").mockResolvedValue([keys]);
    spyOn(appDAO, "findById").mockResolvedValue(undefined);
    spyOn(appDAO, "deleteIssues").mockResolvedValue([]);
    spyOn(sourceMapDAO, "deleteByApp").mockResolvedValue([]);
    spyOn(objectStore, "deleteObjects").mockResolvedValue();
    const forget = spyOn(cache, "forget");

    await handleAppDelete(message({ projectId, appId, purge: false }));

    expect(remove).toHaveBeenCalledWith(appId, projectId);
    expect(forget).toHaveBeenCalledWith(
      cache.keys.scopes,
      cache.keys.apps.byPublicKey("key"),
      cache.keys.apps.byToken("hash"),
    );
  });

  it("forgets nothing when the route deleted the row", async () => {
    spyOn(appDAO, "delete").mockResolvedValue([]);
    spyOn(appDAO, "findById").mockResolvedValue(undefined);
    spyOn(appDAO, "deleteIssues").mockResolvedValue([]);
    spyOn(sourceMapDAO, "deleteByApp").mockResolvedValue([]);
    spyOn(objectStore, "deleteObjects").mockResolvedValue();
    const forget = spyOn(cache, "forget");

    await handleAppDelete(message({ projectId, appId, purge: false }));

    expect(forget).not.toHaveBeenCalled();
  });

  it("leaves an app of another project alone", async () => {
    spyOn(appDAO, "delete").mockResolvedValue([]);
    spyOn(appDAO, "findById").mockResolvedValue({ id: appId } as never);
    const issues = spyOn(appDAO, "deleteIssues");
    const deleteObjects = spyOn(objectStore, "deleteObjects");
    const queued = publish();
    const job = message({ projectId, appId, purge: true });

    await handleAppDelete(job);

    expect(issues).not.toHaveBeenCalled();
    expect(deleteObjects).not.toHaveBeenCalled();
    expect(queued).not.toHaveBeenCalled();
    expect(job.ack).toHaveBeenCalled();
  });

  it("queues no purge without one", async () => {
    spyOn(appDAO, "delete").mockResolvedValue([]);
    spyOn(appDAO, "findById").mockResolvedValue(undefined);
    spyOn(appDAO, "deleteIssues").mockResolvedValue([]);
    spyOn(sourceMapDAO, "deleteByApp").mockResolvedValue([]);
    spyOn(objectStore, "deleteObjects").mockResolvedValue();
    const queued = publish();

    await handleAppDelete(message({ projectId, appId, purge: false }));

    expect(queued).not.toHaveBeenCalled();
  });
});

describe("project duplicate job", () => {
  it("copies page after page until none is left", async () => {
    const copy = spyOn(projectDAO, "copyApps").mockImplementation(
      pages<string | undefined>("a", "b", undefined),
    );
    const job = message({ sourceId: projectId, projectId: appId });

    await handleProjectDuplicate(job);

    expect(copy.mock.calls.map(([, , after]) => after)).toEqual([
      undefined,
      "a",
      "b",
    ]);
    expect(job.working).toHaveBeenCalledTimes(2);
    expect(job.ack).toHaveBeenCalled();
  });
});

describe("purge job", () => {
  const due = new Date(0).toISOString();

  it("puts back a purge not yet due", async () => {
    const job = message({
      projectId,
      purgeAfter: new Date(Date.now() + 60_000).toISOString(),
    });

    await handleAppPurge(job);

    expect(job.nak.mock.calls[0]![0]).toBeGreaterThan(50_000);
  });

  it("purges a whole project", async () => {
    const purge = spyOn(retentionDAO, "purgeProject").mockResolvedValue();
    const replays = spyOn(ingest, "purgeReplays").mockResolvedValue();

    await handleAppPurge(message({ projectId, purgeAfter: due }));

    expect(purge).toHaveBeenCalledWith(projectId);
    expect(replays).toHaveBeenCalledWith(projectId);
  });

  it("keeps the data of an app whose delete failed", async () => {
    spyOn(appDAO, "findById").mockResolvedValue({ id: appId } as never);
    const purge = spyOn(retentionDAO, "purgeApp");
    const job = message({ projectId, appId, purgeAfter: due });

    await handleAppPurge(job);

    expect(purge).not.toHaveBeenCalled();
    expect(job.ack).toHaveBeenCalled();
  });

  it("retries a failed purge a minute later", async () => {
    spyOn(retentionDAO, "purgeProject").mockRejectedValue(new Error("down"));
    const job = message({ projectId, purgeAfter: due });

    await handleAppPurge(job);

    expect(job.nak).toHaveBeenCalledWith(60_000);
  });
});
