/**
 * HTTP branches not covered by the main feature-flag suite: segment PATCH and
 * DELETE through the API.
 */
import { describe, it, expect, beforeAll } from "bun:test";
import {
  makeApiRequest,
  startTestApp,
  TEST_ORIGIN,
  uniq,
  json,
  type TestApp,
} from "./test-helpers";

const apiRequest = makeApiRequest(() => TEST_ORIGIN);

let app: TestApp;

beforeAll(async () => {
  app = await startTestApp();
});

describe("segment mutation branches", () => {
  it("patches and deletes a segment", async () => {
    const created = await json<{ id: string }>(
      await apiRequest(
        "POST",
        `/api/projects/${app.projectId}/feature-flags/segments`,
        {
          projectId: app.projectId,
          name: `patch-${uniq()}`,
          rules: [],
        },
      ),
    );

    const patched = await json<{
      name: string;
      description: string;
      rules: unknown[];
    }>(
      await apiRequest(
        "PATCH",
        `/api/projects/${app.projectId}/feature-flags/segments/${created.id}`,
        {
          name: "Renamed",
          description: "desc",
          rules: [
            {
              attribute: "user.plan",
              operator: "equals",
              value: "pro",
            },
          ],
        },
      ),
    );
    expect(patched.name).toBe("Renamed");
    expect(patched.description).toBe("desc");
    expect(patched.rules).toHaveLength(1);

    expect(
      (
        await apiRequest(
          "DELETE",
          `/api/projects/${app.projectId}/feature-flags/segments/${created.id}`,
        )
      ).status,
    ).toBe(200);

    const listed = await json<Array<{ id: string }>>(
      await apiRequest(
        "GET",
        `/api/projects/${app.projectId}/feature-flags/segments?limit=100`,
      ),
    );
    expect(listed.some((segment) => segment.id === created.id)).toBe(false);
  });
});
