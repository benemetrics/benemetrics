import { describe, expect, it } from "bun:test";
import { projectDAO } from "db/dao/projects";
import { featureFlagDAO } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";

const uniq = () => crypto.randomUUID().slice(0, 8);
const projectId = async () => (await projectDAO.create({ name: "p" })).id;

describe("flag segments join table", () => {
  it("preserves the order the caller supplied", async () => {
    const project = await projectId();
    const first = await segmentDAO.create({
      projectId: project,
      name: `seg-a-${uniq()}`,
      description: "",
      rules: [],
    });
    const second = await segmentDAO.create({
      projectId: project,
      name: `seg-b-${uniq()}`,
      description: "",
      rules: [],
    });

    const flag = await featureFlagDAO.create({
      projectId: project,
      key: `ordered-${uniq()}`,
      type: "boolean",
      segments: [second.id, first.id],
    });

    expect(flag.segments).toEqual([second.id, first.id]);
  });

  it("detaches a deleted segment and leaves no audience", async () => {
    const project = await projectId();
    const only = await segmentDAO.create({
      projectId: project,
      name: `only-${uniq()}`,
      description: "",
      rules: [],
    });
    const flag = await featureFlagDAO.create({
      projectId: project,
      key: `detach-${uniq()}`,
      type: "boolean",
      segments: [only.id],
    });
    expect(flag.segments).toEqual([only.id]);

    await segmentDAO.delete(only.id, project);
    expect((await featureFlagDAO.findById(flag.id))!.segments).toEqual([]);
  });

  it("bumps linked flags only when the audience changes", async () => {
    const project = await projectId();
    const segment = await segmentDAO.create({
      projectId: project,
      name: `touch-${uniq()}`,
      rules: [],
    });
    const flag = await featureFlagDAO.create({
      projectId: project,
      key: `touch-${uniq()}`,
      type: "boolean",
      segments: [segment.id],
    });

    await segmentDAO.update(segment.id, { name: "renamed", description: "d" });
    expect((await featureFlagDAO.findById(flag.id))!.updatedAt).toBe(
      flag.updatedAt,
    );

    await segmentDAO.update(segment.id, { match: "any" });
    expect((await featureFlagDAO.findById(flag.id))!.updatedAt).not.toBe(
      flag.updatedAt,
    );
  });
});
