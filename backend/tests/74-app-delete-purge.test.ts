import { describe, it, expect } from "bun:test";
import { eventsDAO, issueEventsDAO, metricsDAO } from "clickhouse";
import { chQuery } from "clickhouse/client";
import { raw } from "clickhouse/params";
import { events, issueEvents } from "clickhouse/schema/events";
import { metrics } from "clickhouse/schema/metrics";
import { replayObjectPrefix } from "../domain/ingest";
import { objectStore } from "../object-store";
import { appDAO } from "db/dao/apps";
import { natsStream, TOPICS } from "../nats";
import {
  ADMIN_HEADERS,
  handleFetch,
  startTestApp,
  TEST_ORIGIN,
  waitFor,
} from "./test-helpers";

async function seed(app: { projectId: string; appId: string }) {
  const receivedAt = new Date().toISOString();
  const id = crypto.randomUUID();
  await eventsDAO.insert([
    {
      id,
      projectId: app.projectId,
      appId: app.appId,
      envelopeHeader: "{}",
      envelopeItems: "[]",
      release: "",
      receivedAt,
    },
  ]);
  await metricsDAO.insert([
    {
      projectId: app.projectId,
      appId: app.appId,
      eventId: id,
      metric: "duration",
      value: 1,
      dimension: "GET /",
      tags: {},
      receivedAt,
    },
  ]);
  await issueEventsDAO.insert([
    {
      appId: app.appId,
      projectId: app.projectId,
      eventId: id,
      messageId: id,
      fingerprint: "fp",
      title: "Error",
      culprit: "",
      type: "error",
      level: "error",
      release: "",
      environment: "",
      user: "",
      replayId: "",
      tags: {},
      receivedAt,
    },
  ]);
  const key = `${replayObjectPrefix(app.projectId, app.appId, "r1")}segment.json`;
  await objectStore().write(key, "[]");
  return key;
}

async function stored(app: { projectId: string; appId: string }, key: string) {
  const counts = await Promise.all(
    [events, metrics, issueEvents].map(async (table) => {
      const [row] = await chQuery<{ c: string }>(
        raw(
          `SELECT count() AS c FROM ${table.qualifiedName}
            WHERE projectId = {projectId:String} AND appId = {appId:String}`,
          { projectId: app.projectId, appId: app.appId },
        ),
      );
      return Number(row?.c);
    }),
  );
  return { counts, replay: await objectStore().exists(key) };
}

const deleteApp = (
  app: { projectId: string; appId: string },
  query = "",
) =>
  handleFetch(
    `${TEST_ORIGIN}/api/projects/${app.projectId}/apps/${app.appId}${query}`,
    { method: "DELETE", headers: ADMIN_HEADERS },
  );

describe("App delete", () => {
  it("keeps the stored data without purge", async () => {
    const app = await startTestApp();
    const key = await seed(app);
    expect((await deleteApp(app)).status).toBe(200);
    expect(await stored(app, key)).toEqual({ counts: [1, 1, 1], replay: true });
    await objectStore().delete(key);
  });

  it("deletes the stored data after the purge delay with purge=true", async () => {
    const app = await startTestApp();
    const key = await seed(app);
    // The delay stays set until the delete job has queued the purge with it.
    process.env.APP_PURGE_DELAY_MS = "1500";
    try {
      expect((await deleteApp(app, "?purge=true")).status).toBe(200);
      expect(
        (
          await handleFetch(`${TEST_ORIGIN}/api/apps/${app.appId}`, {
            headers: ADMIN_HEADERS,
          })
        ).status,
      ).toBe(404);
      expect(await stored(app, key)).toEqual({
        counts: [1, 1, 1],
        replay: true,
      });
      expect(
        await waitFor(
          () => stored(app, key),
          (state) => !state.replay && state.counts.every((c) => c === 0),
        ),
      ).toEqual({ counts: [0, 0, 0], replay: false });
    } finally {
      delete process.env.APP_PURGE_DELAY_MS;
    }
  });

  it("purges an app deleted earlier without purge", async () => {
    const app = await startTestApp();
    const key = await seed(app);
    expect((await deleteApp(app)).status).toBe(200);
    process.env.APP_PURGE_DELAY_MS = "500";
    try {
      // Access is the project's, so the repeat reaches the route.
      expect((await deleteApp(app, "?purge=true")).status).toBe(200);
      expect(
        await waitFor(
          () => stored(app, key),
          (state) => !state.replay && state.counts.every((c) => c === 0),
        ),
      ).toEqual({ counts: [0, 0, 0], replay: false });
    } finally {
      delete process.env.APP_PURGE_DELAY_MS;
    }
  });

  it("purges nothing for an app that still exists", async () => {
    const kept = await startTestApp();
    const keptKey = await seed(kept);
    await natsStream.publish(
      TOPICS.APP_PURGE,
      JSON.stringify({
        projectId: kept.projectId,
        appId: kept.appId,
        purgeAfter: new Date().toISOString(),
      }),
    );
    const deleted = await startTestApp();
    const deletedKey = await seed(deleted);
    process.env.APP_PURGE_DELAY_MS = "500";
    try {
      await deleteApp(deleted, "?purge=true");
      expect(
        await waitFor(
          () => stored(deleted, deletedKey),
          (state) => !state.replay,
        ),
      ).toMatchObject({ replay: false });
    } finally {
      delete process.env.APP_PURGE_DELAY_MS;
    }
    expect(await stored(kept, keptKey)).toEqual({
      counts: [1, 1, 1],
      replay: true,
    });
    await objectStore().delete(keptKey);
  });

  it("purges a project deleted with purge=true", async () => {
    const app = await startTestApp();
    const key = await seed(app);
    process.env.APP_PURGE_DELAY_MS = "500";
    try {
      expect(
        (
          await handleFetch(
            `${TEST_ORIGIN}/api/projects/${app.projectId}?purge=true`,
            { method: "DELETE", headers: ADMIN_HEADERS },
          )
        ).status,
      ).toBe(200);
      // The delay stays set until the job has queued the purge with it.
      expect(
        await waitFor(
          () => stored(app, key),
          (state) => !state.replay && state.counts.every((c) => c === 0),
        ),
      ).toEqual({ counts: [0, 0, 0], replay: false });
    } finally {
      delete process.env.APP_PURGE_DELAY_MS;
    }
  });

  it("purges a project deleted with purge=true after a delete without it", async () => {
    const app = await startTestApp();
    const key = await seed(app);
    const deleteProject = (purge: boolean) =>
      handleFetch(
        `${TEST_ORIGIN}/api/projects/${app.projectId}?purge=${purge}`,
        { method: "DELETE", headers: ADMIN_HEADERS },
      );
    expect((await deleteProject(false)).status).toBe(200);
    await waitFor(
      () => appDAO.findById(app.appId),
      (row) => row === undefined,
    );
    expect(await stored(app, key)).toEqual({ counts: [1, 1, 1], replay: true });

    // The apps are gone; the purge keys on the project, so it still runs.
    // The delay stays set until the job has queued the purge with it.
    process.env.APP_PURGE_DELAY_MS = "500";
    try {
      expect((await deleteProject(true)).status).toBe(200);
      expect(
        await waitFor(
          () => stored(app, key),
          (state) => !state.replay && state.counts.every((c) => c === 0),
        ),
      ).toEqual({ counts: [0, 0, 0], replay: false });
    } finally {
      delete process.env.APP_PURGE_DELAY_MS;
    }
  });

  it("rejects an unknown purge value", async () => {
    const app = await startTestApp();
    expect((await deleteApp(app, "?purge=yes")).status).toBe(400);
  });
});
