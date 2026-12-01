/**
 * API Test: `DELETE /api/apps/:appId` and its `purge` option.
 *
 * - Without `purge`, the app's stored events, metrics, issue events and
 *   replay segments stay until retention expires them.
 * - With `purge=true`, the app row goes at once (ingest stops) and a queued
 *   JetStream job deletes the stored data after APP_PURGE_DELAY_MS.
 * - A job for an app that still exists (its delete failed) purges nothing.
 * - A project delete with `purge=true` queues the purge for each of its apps.
 *
 * The job is queued before the row is deleted, so a delay shorter than the
 * delete would see the app still there and skip the purge: tests use 500ms.
 */

import { describe, it, expect } from "bun:test";
import { eventsDAO, issueEventsDAO, metricsDAO } from "clickhouse";
import { chQuery } from "clickhouse/client";
import { raw } from "clickhouse/params";
import { events, issueEvents } from "clickhouse/schema/events";
import { metrics } from "clickhouse/schema/metrics";
import { objectStore, replayObjectPrefix } from "../domain/ingest";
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

const deleteApp = (appId: string, query = "") =>
  handleFetch(`${TEST_ORIGIN}/api/apps/${appId}${query}`, {
    method: "DELETE",
    headers: ADMIN_HEADERS,
  });

describe("App delete", () => {
  it("keeps the stored data without purge", async () => {
    const app = await startTestApp();
    const key = await seed(app);
    expect((await deleteApp(app.appId)).status).toBe(200);
    expect(await stored(app, key)).toEqual({ counts: [1, 1, 1], replay: true });
    await objectStore().delete(key);
  });

  it("deletes the stored data after the purge delay with purge=true", async () => {
    const app = await startTestApp();
    const key = await seed(app);
    process.env.APP_PURGE_DELAY_MS = "1500";
    try {
      expect((await deleteApp(app.appId, "?purge=true")).status).toBe(200);
    } finally {
      delete process.env.APP_PURGE_DELAY_MS;
    }
    // The app is gone at once; its data waits for the delay.
    expect(
      (
        await handleFetch(`${TEST_ORIGIN}/api/apps/${app.appId}`, {
          headers: ADMIN_HEADERS,
        })
      ).status,
    ).toBe(404);
    expect(await stored(app, key)).toEqual({ counts: [1, 1, 1], replay: true });
    expect(
      await waitFor(
        () => stored(app, key),
        (state) => !state.replay && state.counts.every((c) => c === 0),
      ),
    ).toEqual({ counts: [0, 0, 0], replay: false });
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
    // A second, real purge queued behind it: once it is done, the first job
    // has been handled too.
    const deleted = await startTestApp();
    const deletedKey = await seed(deleted);
    process.env.APP_PURGE_DELAY_MS = "500";
    try {
      await deleteApp(deleted.appId, "?purge=true");
    } finally {
      delete process.env.APP_PURGE_DELAY_MS;
    }
    expect(
      await waitFor(
        () => stored(deleted, deletedKey),
        (state) => !state.replay,
      ),
    ).toMatchObject({ replay: false });
    expect(await stored(kept, keptKey)).toEqual({
      counts: [1, 1, 1],
      replay: true,
    });
    await objectStore().delete(keptKey);
  });

  it("purges every app of a project deleted with purge=true", async () => {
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
    } finally {
      delete process.env.APP_PURGE_DELAY_MS;
    }
    expect(
      await waitFor(
        () => stored(app, key),
        (state) => !state.replay && state.counts.every((c) => c === 0),
      ),
    ).toEqual({ counts: [0, 0, 0], replay: false });
  });

  it("rejects an unknown purge value", async () => {
    const app = await startTestApp();
    expect((await deleteApp(app.appId, "?purge=yes")).status).toBe(400);
  });
});
