/**
 * API Test: feature-flag admin edge branches.
 *
 * Covers the edge branches of `backend/routes/feature-flags.ts`: omitted and
 * reserved variants, value/variant validation, the PATCH branches (value,
 * variants, segments, primaryMetric, immutable key/type, the rejected
 * targetingRules and the 404) and the dry-run preview.
 */

import { describe, it, expect, beforeAll } from "bun:test";
import {
  startTestApp,
  TEST_ORIGIN,
  type TestApp,
  makeApiRequest,
  uniq,
  json,
} from "./test-helpers";
const admin = makeApiRequest(() => TEST_ORIGIN);

interface FlagDto {
  id: string;
  key: string;
  type: string;
  value: string;
  description: string;
  variants: Array<{
    key: string;
    name: string;
    value: unknown;
    weight: number;
  }>;
  segments: string[];
  primaryMetric: string;
}

let app: TestApp;

beforeAll(async () => {
  app = await startTestApp();
});

async function createFlag(
  type: "boolean" | "string" | "number" | "json",
  extras: Record<string, unknown> = {},
): Promise<FlagDto> {
  const response = await admin(
    "POST",
    `/api/projects/${app.projectId}/feature-flags`,
    {
      projectId: app.projectId,
      key: `edge-${type}-${uniq()}`,
      type,
      value:
        type === "string"
          ? "blue"
          : type === "number"
            ? 42
            : type === "json"
              ? '{"a":1}'
              : false,
      ...extras,
    },
  );
  expect(response.status).toBe(200);
  return json<FlagDto>(response);
}

describe("Omitted and reserved variants", () => {
  it("stores zero arms when variants are omitted", async () => {
    const flag = await createFlag("string");
    expect(flag.variants).toEqual([]);
  });

  it("rejects the reserved default key", async () => {
    const response = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags`,
      {
        projectId: app.projectId,
        key: `reserved-${uniq()}`,
        type: "string",
        value: "blue",
        variants: [
          { key: "default", name: "Default", value: "blue", weight: 100 },
        ],
      },
    );
    expect(response.status).toBe(400);
  });
});

describe("Value and variant validation", () => {
  it("rejects keys that cannot be an OFREP path segment", async () => {
    for (const key of ["", "has space", "a/b"]) {
      const response = await admin(
        "POST",
        `/api/projects/${app.projectId}/feature-flags`,
        {
          projectId: app.projectId,
          key,
          type: "boolean",
          value: false,
        },
      );
      expect(response.status).toBe(400);
    }
  });

  it("rejects a value that does not match the flag type", async () => {
    const response = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags`,
      {
        projectId: app.projectId,
        key: `bad-value-${uniq()}`,
        type: "boolean",
        value: "yes",
      },
    );
    expect(response.status).toBe(400);
  });

  it("rejects invalid JSON for a json flag", async () => {
    const response = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags`,
      {
        projectId: app.projectId,
        key: `bad-json-${uniq()}`,
        type: "json",
        value: "{not json",
      },
    );
    expect(response.status).toBe(400);
  });

  it("rejects duplicate variant keys", async () => {
    const response = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags`,
      {
        projectId: app.projectId,
        key: `dup-variants-${uniq()}`,
        type: "boolean",
        value: false,
        variants: [
          { key: "dup", name: "A", value: false, weight: 50 },
          { key: "dup", name: "B", value: true, weight: 50 },
        ],
      },
    );
    expect(response.status).toBe(400);
  });

  it("rejects a patch value that does not match the flag type", async () => {
    const flag = await createFlag("boolean");
    const response = await admin(
      "PATCH",
      `/api/projects/${app.projectId}/feature-flags/${flag.id}`,
      {
        value: "yes",
      },
    );
    expect(response.status).toBe(400);
  });
});

describe("Feature-flag PATCH branches", () => {
  async function patch(
    id: string,
    body: Record<string, unknown>,
  ): Promise<Response> {
    return admin(
      "PATCH",
      `/api/projects/${app.projectId}/feature-flags/${id}`,
      body,
    );
  }

  it("patches description, variants, segments and primaryMetric", async () => {
    const flag = await createFlag("string");

    const variants = [
      { key: "control", name: "Control", value: "a", weight: 40 },
      { key: "treatment", name: "Treatment", value: "b", weight: 60 },
    ];
    const segments: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const createdSegment = await admin(
        "POST",
        `/api/projects/${app.projectId}/feature-flags/segments`,
        {
          projectId: app.projectId,
          name: `edge-segment-${uniq()}`,
          rules: [],
        },
      );
      segments.push((await json<{ id: string }>(createdSegment)).id);
    }

    const response = await patch(flag.id, {
      description: "Patched description",
      variants,
      segments,
      primaryMetric: "signup",
    });
    expect(response.status).toBe(200);
    const updated = (await response.json()) as FlagDto;
    expect(updated.description).toBe("Patched description");
    expect(updated.variants).toEqual(variants);
    expect(updated.segments).toEqual(segments);
    expect(updated.primaryMetric).toBe("signup");
  });

  it("rejects flag targetingRules: rules live on groups now", async () => {
    const flag = await createFlag("string");

    const response = await patch(flag.id, {
      targetingRules: [
        {
          attribute: "user.email",
          operator: "ends_with",
          value: "@example.com",
        },
      ],
    });
    expect(response.status).toBe(400);
  });

  it("does not change key or type on patch", async () => {
    const flag = await createFlag("boolean");
    const response = await patch(flag.id, {
      key: "renamed-key",
      type: "string",
      description: "Renamed",
    });
    expect(response.status).toBe(200);
    const updated = (await response.json()) as FlagDto;
    expect(updated.key).toBe(flag.key);
    expect(updated.type).toBe("boolean");
    expect(updated.description).toBe("Renamed");
  });

  it("rejects a removed flag name on patch (400)", async () => {
    const flag = await createFlag("boolean");
    const response = await patch(flag.id, { name: "Nope" });
    expect(response.status).toBe(400);
  });

  it("updates the default value on patch", async () => {
    const flag = await createFlag("boolean");
    const response = await patch(flag.id, { value: true });
    expect(response.status).toBe(200);
    const updated = (await response.json()) as FlagDto;
    expect(updated.value).toBe("true");
  });

  it("rejects invalid variants on patch (400)", async () => {
    const flag = await createFlag("boolean");
    const response = await patch(flag.id, {
      variants: [
        { key: "control", name: "Control", value: false, weight: 60 },
        { key: "treatment", name: "Treatment", value: true, weight: 60 },
      ],
    });
    expect(response.status).toBe(400);
  });

  it("404s an unknown flag", async () => {
    const response = await patch(crypto.randomUUID(), {
      description: "missing",
    });
    expect(response.status).toBe(404);
  });
});

describe("Dry-run preview", () => {
  it("previews a draft flag as if it were active", async () => {
    const segmentResponse = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags/segments`,
      {
        projectId: app.projectId,
        name: `preview-everyone-${uniq()}`,
        rules: [],
      },
    );
    expect(segmentResponse.status).toBe(200);
    const segment = await json<{ id: string }>(segmentResponse);
    const flag = await createFlag("boolean", {
      segments: [segment.id],
      variants: [{ key: "on", name: "On", value: true, weight: 100 }],
    });

    const response = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags/${flag.id}/dry-run`,
      {
        targetingKey: "preview-user",
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      variant: "on",
      value: true,
      reason: "SPLIT",
    });
  });

  it("matches a segment created after the project's config was cached", async () => {
    const flag = await createFlag("boolean", {
      variants: [{ key: "on", name: "On", value: true, weight: 100 }],
    });
    const dryRun = (body: Record<string, unknown>) =>
      admin(
        "POST",
        `/api/projects/${app.projectId}/feature-flags/${flag.id}/dry-run`,
        { targetingKey: "preview-user", ...body },
      );
    // Fills the project's config cache.
    expect((await dryRun({})).status).toBe(200);
    const segment = await json<{ id: string }>(
      await admin(
        "POST",
        `/api/projects/${app.projectId}/feature-flags/segments`,
        { name: `late-everyone-${uniq()}`, rules: [] },
      ),
    );

    const response = await dryRun({ segments: [segment.id] });
    expect(await response.json()).toMatchObject({
      variant: "on",
      reason: "SPLIT",
    });
  });

  it("reports an audience miss as DEFAULT", async () => {
    const flag = await createFlag("boolean");
    const response = await admin(
      "POST",
      `/api/projects/${app.projectId}/feature-flags/${flag.id}/dry-run`,
      {
        targetingKey: "preview-user",
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      variant: "default",
      reason: "DEFAULT",
    });
  });
});
