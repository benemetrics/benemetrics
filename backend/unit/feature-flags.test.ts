import { describe, expect, it, spyOn } from "bun:test";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { scopeDAO } from "db/dao/permissions/scope";
import { FLAG_CHANGE_SUBJECT, nats } from "../nats";
import { resolveSegments } from "../domain/flag-validation";
import { expectHttpErrorAsync } from "./assert-http";
import { call, signIn } from "./helpers";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const segmentId = "0190f5a0-0000-7000-8000-00000000000b";
const segment = {
  id: segmentId,
  projectId,
  name: "pro",
  description: "",
  match: "all",
  rules: [],
  updatedAt: "2026-12-09T00:00:00.000Z",
};
const segmentPath = `/api/projects/${projectId}/feature-flags/segments/${segmentId}`;
const reach = () =>
  spyOn(scopeDAO, "check").mockResolvedValue({ writable: true });
const rule = { attribute: "user.plan", operator: "equals", value: "pro" };

describe("segment routes", () => {
  it("patches a segment, and tells the evaluators only when its audience changes", async () => {
    signIn();
    reach();
    spyOn(segmentDAO, "findById").mockResolvedValue(segment as never);
    const update = spyOn(segmentDAO, "update").mockResolvedValue({
      ...segment,
      name: "Renamed",
    } as never);
    const publish = spyOn(nats, "publish").mockReturnValue(undefined as never);

    const renamed = await call("PATCH", segmentPath, { name: "Renamed" });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ name: "Renamed" });
    expect(update).toHaveBeenCalledWith(segmentId, { name: "Renamed" });
    expect(publish).not.toHaveBeenCalled();

    expect((await call("PATCH", segmentPath, { rules: [rule] })).status).toBe(
      200,
    );
    expect(publish).toHaveBeenCalledWith(FLAG_CHANGE_SUBJECT);
  });

  it("answers another project's segment with 404", async () => {
    signIn();
    reach();
    spyOn(segmentDAO, "findById").mockResolvedValue({
      ...segment,
      projectId: crypto.randomUUID(),
    } as never);
    const update = spyOn(segmentDAO, "update");

    expect((await call("PATCH", segmentPath, { name: "x" })).status).toBe(404);
    expect(update).not.toHaveBeenCalled();
  });

  it("deletes a segment within the project, gone or not, with 200", async () => {
    signIn();
    reach();
    const remove = spyOn(segmentDAO, "delete").mockResolvedValue(
      undefined as never,
    );
    const publish = spyOn(nats, "publish").mockReturnValue(undefined as never);

    const response = await call("DELETE", segmentPath);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    expect(remove).toHaveBeenCalledWith(segmentId, projectId);
    expect(publish).toHaveBeenCalledWith(FLAG_CHANGE_SUBJECT);
  });
});

describe("resolveSegments", () => {
  it("gives no audience when omitted, and refuses another project's segment (400)", async () => {
    const idsInProject = spyOn(segmentDAO, "idsInProject").mockResolvedValue(
      [],
    );
    expect(await resolveSegments(projectId, undefined)).toEqual([]);
    expect(idsInProject).not.toHaveBeenCalled();

    await expectHttpErrorAsync(
      resolveSegments(projectId, [segmentId]),
      400,
      "does not belong to this project",
    );
  });

  it("keeps each requested segment once, in order", async () => {
    const other = crypto.randomUUID();
    spyOn(segmentDAO, "idsInProject").mockResolvedValue([other, segmentId]);
    expect(
      await resolveSegments(projectId, [segmentId, other, segmentId]),
    ).toEqual([segmentId, other]);
  });
});
