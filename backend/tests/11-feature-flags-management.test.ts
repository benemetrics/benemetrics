/**
 * API Test: Feature Flags Management API
 *
 * Tests the feature flags management API endpoints.
 * Runs in-process through app.handle (no listener, no port).
 */

import { describe, it, expect } from "bun:test";
import {
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
  type TestApp,
  makeApiRequest,
} from "./test-helpers";
const apiRequest = makeApiRequest(() => TEST_ORIGIN);
const baseUrl = TEST_ORIGIN;

interface FeatureFlag {
  id: string;
  key: string;
  description: string;
  type: "boolean" | "string" | "number" | "json";
  value: any;
  variants: Array<{ key: string; name: string; value: any; weight: number }>;
  segments: Array<string>;
  status: "draft" | "active" | "paused" | "archived";
  primaryMetric: string;
  createdAt?: string;
  updatedAt: string;
}

// The flags belong to a project; the SDK surface resolves them in the
// app's project, so the tests share one app.
let testApp: Promise<TestApp> | null = null;
async function benemetricsApp(): Promise<TestApp> {
  testApp ??= startTestApp();
  return testApp;
}
async function flagProjectId(): Promise<string> {
  return (await benemetricsApp()).projectId;
}

async function benemetricsRequest(
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const app = await benemetricsApp();
  const url = new URL(`${baseUrl}${path}`);
  url.searchParams.set("sentry_key", app.publicKey);

  const options: RequestInit = {
    method,
    headers: { "Content-Type": "application/json" },
  };

  if (body !== undefined) {
    options.body = JSON.stringify(body);
  }

  return await fetch(url, options);
}

describe("Feature Flags Management API", () => {
  describe("POST /api/feature-flags", () => {
    it("should create a new boolean feature flag", async () => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "new-checkout-flow",
          description: "Enables the redesigned checkout experience",
          type: "boolean",
          value: false,
          variants: [
            { key: "control", name: "Control", value: false, weight: 50 },
            { key: "treatment", name: "New Flow", value: true, weight: 50 },
          ],
        },
      );

      expect(response.status).toBe(200);
      const data = (await response.json()) as FeatureFlag;
      expect(data.id).toBeDefined();
      expect(data.key).toBe("new-checkout-flow");
      expect(data.description).toBe(
        "Enables the redesigned checkout experience",
      );
      expect(data.type).toBe("boolean");
      expect(data.status).toBe("draft");
      expect(data.variants).toHaveLength(2);
    });

    it("should attach an audience segment when creating a flag", async () => {
      const segmentResponse = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/segments`,
        {
          projectId: await flagProjectId(),
          name: `Audience Segment ${Date.now()}`,
          rules: [
            {
              attribute: "user.plan",
              operator: "equals",
              value: "enterprise",
            },
          ],
        },
      );
      const segment = (await segmentResponse.json()) as { id: string };
      expect(segment.id).toBeDefined();

      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: `audience-flag-${Date.now()}`,
          type: "boolean",
          value: false,
          segments: [segment.id],
        },
      );

      expect(response.status).toBe(200);
      const data = (await response.json()) as FeatureFlag;
      expect(data.segments).toEqual([segment.id]);
    });

    it("should create a string feature flag with multiple variants", async () => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "button-color",
          type: "string",
          value: "blue",
          variants: [
            { key: "control", name: "Blue", value: "blue", weight: 33 },
            { key: "variant_a", name: "Green", value: "green", weight: 33 },
            { key: "variant_b", name: "Orange", value: "orange", weight: 34 },
          ],
        },
      );

      expect(response.status).toBe(200);
      const data = (await response.json()) as FeatureFlag;
      const variants = data.variants as Array<{
        key: string;
        value: unknown;
      }>;
      expect(variants).toHaveLength(3);
      expect(variants[0]!.value).toBe("blue");
    });

    it("should return 400 for missing required fields", async () => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
        },
      );

      expect(response.status).toBe(400);
    });

    it("should reject request without admin auth", async () => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "no-auth-test",
          type: "boolean",
          value: false,
        },
        "",
      );

      expect(response.status).toBe(401);
    });
  });

  describe("GET /api/feature-flags", () => {
    it("should list feature flags with a limit", async () => {
      const projectId = (await startTestApp()).projectId;
      for (const suffix of ["a", "b", "c"]) {
        await apiRequest("POST", `/api/projects/${projectId}/feature-flags`, {
          projectId,
          key: `limit-${suffix}-${Date.now()}`,
          type: "boolean",
          value: false,
        });
      }
      const response = await apiRequest(
        "GET",
        `/api/projects/${projectId}/feature-flags?limit=2`,
      );
      expect(response.status).toBe(200);
      expect((await response.json()) as FeatureFlag[]).toHaveLength(2);
    });

    it("should filter by status", async () => {
      const projectId = (await startTestApp()).projectId;
      const create = async (key: string) =>
        (await (
          await apiRequest("POST", `/api/projects/${projectId}/feature-flags`, {
            projectId,
            key: `${key}-${Date.now()}`,
            type: "boolean",
            value: false,
          })
        ).json()) as FeatureFlag;
      const active = await create("status-active");
      await create("status-draft");
      await apiRequest(
        "POST",
        `/api/projects/${projectId}/feature-flags/${active.id}/status`,
        {
          status: "active",
        },
      );

      const response = await apiRequest(
        "GET",
        `/api/projects/${projectId}/feature-flags?status=active`,
      );
      expect(response.status).toBe(200);
      const data = (await response.json()) as FeatureFlag[];
      expect(data.map((flag) => flag.id)).toEqual([active.id]);
    });

    it("should filter by search case-insensitively", async () => {
      const suffix = "search-" + Date.now();
      const createResponse = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: suffix,
          type: "boolean",
          value: false,
        },
      );
      const created = (await createResponse.json()) as FeatureFlag;

      const response = await apiRequest(
        "GET",
        `/api/projects/${await flagProjectId()}/feature-flags?search=${suffix.toUpperCase()}`,
      );
      expect(response.status).toBe(200);
      const data = (await response.json()) as FeatureFlag[];
      expect(data.some((flag) => flag.id === created.id)).toBe(true);
    });

    it("should reject an invalid status filter", async () => {
      const response = await apiRequest(
        "GET",
        `/api/projects/${await flagProjectId()}/feature-flags?status=bogus`,
      );
      expect(response.status).toBe(400);
    });
  });

  describe("PATCH /api/feature-flags/:id", () => {
    it("should update a feature flag", async () => {
      const createResponse = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "update-test-" + Date.now(),
          type: "boolean",
          value: false,
        },
      );
      const created = (await createResponse.json()) as FeatureFlag;

      const response = await apiRequest(
        "PATCH",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}`,
        {
          description: "Updated description",
          primaryMetric: "checkout_completion",
        },
      );

      expect(response.status).toBe(200);
      const data = (await response.json()) as FeatureFlag;
      expect(data.description).toBe("Updated description");
      expect(data.primaryMetric).toBe("checkout_completion");
    });

    it("cannot overwrite internal columns through a patch", async () => {
      const createResponse = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "guard-test-" + Date.now(),
          type: "boolean",
          value: false,
        },
      );
      const created = (await createResponse.json()) as FeatureFlag;

      const response = await apiRequest(
        "PATCH",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}`,
        {
          id: crypto.randomUUID(),
          createdAt: "1970-01-01T00:00:00.000Z",
        },
      );

      expect(response.status).toBe(200);
      const data = (await response.json()) as FeatureFlag;
      expect(data.id).toBe(created.id);
      expect(data.createdAt).toBe(created.createdAt);
    });
  });

  describe("POST /api/feature-flags/:id/status", () => {
    it("should activate a feature flag", async () => {
      const createResponse = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "status-test-" + Date.now(),
          type: "boolean",
          value: false,
        },
      );
      const created = (await createResponse.json()) as FeatureFlag;

      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}/status`,
        {
          status: "active",
        },
      );

      expect(response.status).toBe(200);
      const data = (await response.json()) as FeatureFlag;
      expect(data.status).toBe("active");
    });

    it("should pause a feature flag", async () => {
      const createResponse = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "pause-test-" + Date.now(),
          type: "boolean",
          value: false,
        },
      );
      const created = (await createResponse.json()) as FeatureFlag;

      await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}/status`,
        {
          status: "active",
        },
      );

      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}/status`,
        {
          status: "paused",
        },
      );

      expect(response.status).toBe(200);
      const data = (await response.json()) as FeatureFlag;
      expect(data.status).toBe("paused");
    });
  });

  describe("Targeting Rules", () => {
    it("rejects flag targeting rules: rules live on groups now", async () => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "targeting-test-" + Date.now(),
          type: "boolean",
          value: false,
          targetingRules: [
            {
              attribute: "user.email",
              operator: "ends_with",
              value: "@company.com",
            },
          ],
          variants: [
            { key: "control", name: "Control", value: false, weight: 50 },
            { key: "treatment", name: "Treatment", value: true, weight: 50 },
          ],
        },
      );

      expect(response.status).toBe(400);
    });
  });

  describe("Segments", () => {
    it("attaches an audience segment on patch", async () => {
      const projectId = await flagProjectId();
      const segmentResponse = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/segments`,
        {
          projectId,
          name: `Patched Segment ${Date.now()}`,
          rules: [],
        },
      );
      const segment = (await segmentResponse.json()) as { id: string };

      const created = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags`,
          {
            projectId,
            key: `patched-segment-${Date.now()}`,
            type: "boolean",
            value: false,
          },
        )
      ).json()) as FeatureFlag;

      const response = await apiRequest(
        "PATCH",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}`,
        { segments: [segment.id] },
      );
      expect(response.status).toBe(200);
      const updated = (await response.json()) as FeatureFlag;
      expect(updated.segments).toEqual([segment.id]);
    });

    it("should create a segment", async () => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/segments`,
        {
          projectId: await flagProjectId(),
          name: "Premium Users",
          description: "Users with premium subscription",
          rules: [
            {
              attribute: "user.custom.subscription_tier",
              operator: "equals",
              value: "premium",
            },
          ],
        },
      );

      expect(response.status).toBe(200);
      const data = (await response.json()) as { id: string; name: string };
      expect(data.id).toBeDefined();
      expect(data.name).toBe("Premium Users");
    });

    it("persists the match mode and rejects anything else", async () => {
      const projectId = await flagProjectId();
      const created = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags/segments`,
          {
            projectId,
            name: `Any group ${Date.now()}`,
            match: "any",
            rules: [
              { attribute: "user.plan", operator: "equals", value: "pro" },
              { attribute: "user.plan", operator: "equals", value: "beta" },
            ],
          },
        )
      ).json()) as { id: string; match: string };
      expect(created.match).toBe("any");

      const patched = await apiRequest(
        "PATCH",
        `/api/projects/${await flagProjectId()}/feature-flags/segments/${created.id}`,
        {
          match: "all",
        },
      );
      expect(patched.status).toBe(200);
      expect(((await patched.json()) as { match: string }).match).toBe("all");

      const invalid = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/segments`,
        {
          projectId,
          name: `Bad match ${Date.now()}`,
          match: "sometimes",
          rules: [],
        },
      );
      expect(invalid.status).toBe(400);
    });

    it("should list segments", async () => {
      const created = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags/segments`,
          {
            projectId: await flagProjectId(),
            name: `listed-${Date.now()}`,
            rules: [],
          },
        )
      ).json()) as { id: string };
      const response = await apiRequest(
        "GET",
        `/api/projects/${await flagProjectId()}/feature-flags/segments?limit=100`,
      );
      expect(response.status).toBe(200);
      const data = (await response.json()) as Array<{ id: string }>;
      expect(data.some((segment) => segment.id === created.id)).toBe(true);
    });

    it("validates segment rules on create and patch", async () => {
      const projectId = await flagProjectId();
      const invalid: Array<[unknown, string]> = [
        [
          { attribute: "request.headers.x", operator: "equals", value: "1" },
          'must start with "user." or "context."',
        ],
        [
          { attribute: "user.plan", operator: "in", value: "pro" },
          "requires an array value",
        ],
        [
          { attribute: "user.plan", operator: "equals", value: ["pro"] },
          "requires a scalar value",
        ],
        [
          { attribute: "user.plan", operator: "between", value: "1" },
          "Invalid request",
        ],
      ];
      const segment = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags/segments`,
          {
            projectId,
            name: `valid-${Date.now()}`,
            rules: [],
          },
        )
      ).json()) as { id: string };

      for (const [rule, error] of invalid) {
        const created = await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags/segments`,
          {
            projectId,
            name: `invalid-${Date.now()}`,
            rules: [rule],
          },
        );
        expect(created.status).toBe(400);
        expect(((await created.json()) as { error: string }).error).toContain(
          error,
        );

        const patched = await apiRequest(
          "PATCH",
          `/api/projects/${await flagProjectId()}/feature-flags/segments/${segment.id}`,
          { rules: [rule] },
        );
        expect(patched.status).toBe(400);
      }
    });
  });

  describe("Measured flags", () => {
    it("creates a flag with a primary metric", async () => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "ab-test-example-" + Date.now(),
          type: "string",
          value: "control",
          primaryMetric: "conversion",
          variants: [
            { key: "control", name: "Control", value: "control", weight: 50 },
            {
              key: "treatment",
              name: "Treatment",
              value: "treatment",
              weight: 50,
            },
          ],
        },
      );

      expect(response.status).toBe(200);
      const data = (await response.json()) as FeatureFlag;
      expect(data.primaryMetric).toBe("conversion");
    });
  });

  describe("Flag scope", () => {
    it("keeps the same key in two projects", async () => {
      const key = `shared-${Date.now()}`;
      const first = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: (await benemetricsApp()).projectId,
          key,
          type: "boolean",
          value: false,
        },
      );
      expect(first.status).toBe(200);

      const otherProject = (await (
        await apiRequest("POST", "/api/projects", {
          name: `Scope ${Date.now()}`,
        })
      ).json()) as { id: string };
      const second = await apiRequest(
        "POST",
        `/api/projects/${otherProject.id}/feature-flags`,
        {
          projectId: otherProject.id,
          key,
          type: "boolean",
          value: true,
        },
      );
      expect(second.status).toBe(200);
    });
  });

  describe("Evaluation API (OFREP)", () => {
    it("should evaluate flags for a user context", async () => {
      const key = "eval-test-" + Date.now();
      const segment = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags/segments`,
          {
            projectId: await flagProjectId(),
            name: `us-${Date.now()}`,
            rules: [
              { attribute: "user.country", operator: "equals", value: "US" },
            ],
          },
        )
      ).json()) as { id: string };
      const created = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key,
          type: "boolean",
          value: false,
          segments: [segment.id],
          variants: [
            { key: "control", name: "Control", value: false, weight: 50 },
            { key: "treatment", name: "Treatment", value: true, weight: 50 },
          ],
        },
      );
      // A draft serves its default; only an active flag serves variants.
      await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/${((await created.json()) as FeatureFlag).id}/status`,
        { status: "active" },
      );

      const response = await benemetricsRequest(
        "POST",
        "/ofrep/v1/evaluate/flags",
        {
          context: {
            targetingKey: "user_123",
            email: "test@company.com",
            country: "US",
          },
        },
      );

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        flags: Array<{
          key: string;
          variant: string;
          value: unknown;
          reason: string;
        }>;
      };
      const flag = body.flags.find((entry) => entry.key === key);
      expect(flag!.reason).toBe("SPLIT");
      expect(["control", "treatment"]).toContain(flag!.variant);
      expect(flag!.value).toBe(flag!.variant === "treatment");
    });
  });

  describe("DELETE /api/feature-flags/:id", () => {
    it("deletes a draft flag idempotently", async () => {
      const projectId = await flagProjectId();
      const created = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags`,
          {
            projectId,
            key: "idem-" + Date.now(),
            type: "boolean",
            value: false,
          },
        )
      ).json()) as FeatureFlag;

      expect(
        (
          await apiRequest(
            "DELETE",
            `/api/projects/${await flagProjectId()}/feature-flags/${created.id}`,
          )
        ).status,
      ).toBe(200);
      const rows = (await (
        await apiRequest(
          "GET",
          `/api/projects/${projectId}/feature-flags?limit=100`,
        )
      ).json()) as FeatureFlag[];
      expect(rows.some((flag) => flag.id === created.id)).toBe(false);
      expect(
        (
          await apiRequest(
            "DELETE",
            `/api/projects/${await flagProjectId()}/feature-flags/${created.id}`,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await apiRequest(
            "DELETE",
            `/api/projects/${await flagProjectId()}/feature-flags/${crypto.randomUUID()}`,
          )
        ).status,
      ).toBe(200);
    });

    it("refuses to delete a non-draft flag", async () => {
      const projectId = await flagProjectId();
      const createResponse = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId,
          key: "delete-active-" + Date.now(),
          type: "boolean",
          value: false,
        },
      );
      const created = (await createResponse.json()) as FeatureFlag;

      await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}/status`,
        {
          status: "active",
        },
      );

      const response = await apiRequest(
        "DELETE",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}`,
      );
      expect(response.status).toBe(400);
      const listed = await apiRequest(
        "GET",
        `/api/projects/${projectId}/feature-flags?limit=100`,
      );
      const rows = (await listed.json()) as FeatureFlag[];
      expect(rows.some((flag) => flag.id === created.id)).toBe(true);
    });
  });

  describe("Flag validation and lifecycle", () => {
    it("rejects variants whose weights exceed 100", async () => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "bad-weights-" + Date.now(),
          type: "boolean",
          value: false,
          variants: [
            { key: "control", name: "Control", value: false, weight: 60 },
            { key: "treatment", name: "Treatment", value: true, weight: 60 },
          ],
        },
      );
      expect(response.status).toBe(400);
    });

    it("rejects the removed rollout percentage on create", async () => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "rollout-" + Date.now(),
          type: "boolean",
          value: false,
          rolloutPercentage: 25,
        },
      );
      expect(response.status).toBe(400);
    });

    it("accepts 1-decimal weights and rejects anything finer", async () => {
      const ok = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "decimal-" + Date.now(),
          type: "boolean",
          value: false,
          variants: [
            { key: "control", name: "Control", value: false, weight: 12.5 },
            { key: "treatment", name: "Treatment", value: true, weight: 0.4 },
          ],
        },
      );
      expect(ok.status).toBe(200);
      expect(
        ((await ok.json()) as FeatureFlag).variants.map((v) => v.weight),
      ).toEqual([12.5, 0.4]);

      for (const weight of [12.55, Number.NaN, Number.POSITIVE_INFINITY, 101]) {
        const bad = await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags`,
          {
            projectId: await flagProjectId(),
            key: "decimal-bad-" + Date.now() + "-" + String(weight),
            type: "boolean",
            value: false,
            variants: [{ key: "only", name: "Only", value: true, weight }],
          },
        );
        expect(bad.status).toBe(400);
      }
    });

    it('rejects the reserved variant key "default"', async () => {
      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags`,
        {
          projectId: await flagProjectId(),
          key: "default-key-" + Date.now(),
          type: "boolean",
          value: false,
          variants: [
            { key: "Default", name: "Default", value: true, weight: 50 },
          ],
        },
      );
      expect(response.status).toBe(400);
    });

    it("accepts an empty variant list as an all-default flag", async () => {
      const key = "all-default-" + Date.now();
      const created = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags`,
          {
            projectId: await flagProjectId(),
            key,
            type: "boolean",
            value: false,
            variants: [],
          },
        )
      ).json()) as FeatureFlag;
      expect(created.variants).toEqual([]);

      const patched = await apiRequest(
        "PATCH",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}`,
        {
          variants: [],
        },
      );
      expect(patched.status).toBe(200);
      expect(((await patched.json()) as FeatureFlag).variants).toEqual([]);
    });

    it("rejects the removed rollout percentage on patch and dry-run", async () => {
      const created = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags`,
          {
            projectId: await flagProjectId(),
            key: "rollout-patch-" + Date.now(),
            type: "boolean",
            value: false,
          },
        )
      ).json()) as FeatureFlag;

      const patched = await apiRequest(
        "PATCH",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}`,
        { rolloutPercentage: 25 },
      );
      expect(patched.status).toBe(400);

      const dry = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}/dry-run`,
        { rolloutPercentage: 25 },
      );
      expect(dry.status).toBe(400);
    });

    it("ignores a key rename on patch because the key is immutable", async () => {
      const first = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags`,
          {
            projectId: await flagProjectId(),
            key: "dup-a-" + Date.now(),
            type: "boolean",
            value: false,
          },
        )
      ).json()) as FeatureFlag;
      const second = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags`,
          {
            projectId: await flagProjectId(),
            key: "dup-b-" + Date.now(),
            type: "boolean",
            value: false,
          },
        )
      ).json()) as FeatureFlag;

      const response = await apiRequest(
        "PATCH",
        `/api/projects/${await flagProjectId()}/feature-flags/${second.id}`,
        {
          key: first.key,
        },
      );
      // Keys are immutable after creation; the patch succeeds but leaves the
      // original key in place (see "does not change key or type on patch").
      expect(response.status).toBe(200);
      const updated = (await response.json()) as FeatureFlag;
      expect(updated.key).toBe(second.key);
    });

    it("treats archived as terminal", async () => {
      const created = (await (
        await apiRequest(
          "POST",
          `/api/projects/${await flagProjectId()}/feature-flags`,
          {
            projectId: await flagProjectId(),
            key: "terminal-" + Date.now(),
            type: "boolean",
            value: false,
          },
        )
      ).json()) as FeatureFlag;

      await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}/status`,
        {
          status: "archived",
        },
      );

      const response = await apiRequest(
        "POST",
        `/api/projects/${await flagProjectId()}/feature-flags/${created.id}/status`,
        {
          status: "active",
        },
      );
      expect(response.status).toBe(400);
    });
  });
});
