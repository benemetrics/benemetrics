/**
 * E2E Test: feature-flag audience segments over a real HTTP listener.
 *
 * Creates a reusable segment, reads it back, and attaches it to a flag.
 * The flags UI consumes this surface; the API is the contract it relies on.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import {
  startTestServer,
  type TestServer,
  makeApiRequest,
} from "./test-helpers";
const api = makeApiRequest(() => testServer.baseUrl);
const SEGMENT_NAME = `Audience ${Date.now()}`;

let testServer: TestServer;
let segmentId = "";
let flagId = "";

describe("Feature-flag segments", () => {
  beforeAll(async () => {
    testServer = await startTestServer();
  }, 30000);

  afterAll(() => {
    testServer?.stop();
  });

  it("creates a segment and reads it back", async () => {
    const created = await api(
      "POST",
      `/api/projects/${testServer.projectId}/feature-flags/segments`,
      {
        projectId: testServer.projectId,
        name: SEGMENT_NAME,
        description: "Enterprise users",
        rules: [
          {
            id: "rule-1",
            attribute: "user.plan",
            operator: "equals",
            value: "enterprise",
          },
        ],
      },
    );
    expect(created.status).toBe(200);
    const segment = (await created.json()) as {
      id: string;
      name: string;
      rules: Array<{ attribute: string; operator: string; value: unknown }>;
    };
    segmentId = segment.id;
    expect(segment.name).toBe(SEGMENT_NAME);
    expect(segment.rules).toEqual([
      {
        attribute: "user.plan",
        operator: "equals",
        value: "enterprise",
      },
    ]);

    const listed = await api(
      "GET",
      `/api/projects/${testServer.projectId}/feature-flags/segments?limit=100`,
    );
    expect(listed.status).toBe(200);
    const segments = (await listed.json()) as Array<{ id: string }>;
    expect(segments.some((entry) => entry.id === segmentId)).toBe(true);
  }, 30000);

  it("attaches the segment to a new flag", async () => {
    const created = await api(
      "POST",
      `/api/projects/${testServer.projectId}/feature-flags`,
      {
        projectId: testServer.projectId,
        key: `segment-flag-${Date.now()}`,
        type: "boolean",
        value: false,
        segments: [segmentId],
      },
    );
    expect(created.status).toBe(200);
    const flag = (await created.json()) as {
      id: string;
      segments: string[];
    };
    flagId = flag.id;
    expect(flag.segments).toEqual([segmentId]);

    const listed = await api(
      "GET",
      `/api/projects/${testServer.projectId}/feature-flags?limit=100`,
    );
    expect(listed.status).toBe(200);
    const flags = (await listed.json()) as Array<{ id: string }>;
    expect(flags.some((entry) => entry.id === flagId)).toBe(true);
  }, 30000);

  it("rejects segment ids that do not belong to the project", async () => {
    const segment = crypto.randomUUID();
    const response = await api(
      "POST",
      `/api/projects/${testServer.projectId}/feature-flags`,
      {
        projectId: testServer.projectId,
        key: `unknown-segment-${Date.now()}`,
        type: "boolean",
        value: false,
        segments: [segment],
      },
    );
    expect(response.status).toBe(400);
  }, 30000);

  it("updates a segment", async () => {
    const created = await api(
      "POST",
      `/api/projects/${testServer.projectId}/feature-flags/segments`,
      {
        projectId: testServer.projectId,
        name: `Editable ${Date.now()}`,
        description: "before",
        rules: [{ attribute: "user.plan", operator: "equals", value: "free" }],
      },
    );
    expect(created.status).toBe(200);
    const segment = (await created.json()) as { id: string };

    const updated = await api(
      "PATCH",
      `/api/projects/${testServer.projectId}/feature-flags/segments/${segment.id}`,
      {
        name: `Edited ${Date.now()}`,
        rules: [{ attribute: "user.plan", operator: "equals", value: "pro" }],
      },
    );
    expect(updated.status).toBe(200);
    const body = (await updated.json()) as {
      name: string;
      rules: Array<{ value: unknown }>;
    };
    expect(body.name).toContain("Edited");
    expect(body.rules[0]?.value).toBe("pro");
  }, 30000);

  it("deletes a segment and leaves flags with no audience", async () => {
    const deleted = await api(
      "DELETE",
      `/api/projects/${testServer.projectId}/feature-flags/segments/${segmentId}`,
    );
    expect(deleted.status).toBe(200);

    const missing = await api(
      "GET",
      `/api/projects/${testServer.projectId}/feature-flags/segments?limit=100`,
    );
    expect(missing.status).toBe(200);
    const remaining = (await missing.json()) as Array<{ id: string }>;
    expect(remaining.some((entry) => entry.id === segmentId)).toBe(false);

    const flagList = await api(
      "GET",
      `/api/projects/${testServer.projectId}/feature-flags?limit=100`,
    );
    expect(flagList.status).toBe(200);
    const flags = (await flagList.json()) as Array<{
      id: string;
      segments: string[];
    }>;
    const flag = flags.find((entry) => entry.id === flagId);
    expect(flag).toBeDefined();
    expect(flag!.segments).not.toContain(segmentId);
    expect(flag!.segments).toEqual([]);
  }, 30000);

  it("deletes a group idempotently", async () => {
    const created = await api(
      "POST",
      `/api/projects/${testServer.projectId}/feature-flags/segments`,
      {
        projectId: testServer.projectId,
        name: `Ordinary ${Date.now()}`,
        rules: [],
      },
    );
    expect(created.status).toBe(200);
    const group = (await created.json()) as { id: string };

    const deleted = await api(
      "DELETE",
      `/api/projects/${testServer.projectId}/feature-flags/segments/${group.id}`,
    );
    expect(deleted.status).toBe(200);
    // DELETE is idempotent: a second delete is still a success.
    const again = await api(
      "DELETE",
      `/api/projects/${testServer.projectId}/feature-flags/segments/${group.id}`,
    );
    expect(again.status).toBe(200);
    const stillListed = await api(
      "GET",
      `/api/projects/${testServer.projectId}/feature-flags/segments?limit=100`,
    );
    const after = (await stillListed.json()) as Array<{ id: string }>;
    expect(after.some((entry) => entry.id === group.id)).toBe(false);
  }, 30000);
});
