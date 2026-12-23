import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { metricCardDAO } from "db/dao/metric-cards";
import { scopeDAO } from "db/dao/permissions/scope";
import { call, signIn } from "./helpers";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const projectId = "0190f5a0-0000-7000-8000-000000000001";
const cardId = "0190f5a0-0000-7000-8000-0000000000c1";
const cards = `/api/apps/${appId}/metric-cards`;
const reach = (writable = true) => {
  signIn();
  spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable });
};
const spec = {
  label: "Queue",
  metric: "queue_depth",
  summary: "latest",
  format: "number",
} as const;
const row = {
  ...spec,
  id: cardId,
  position: 1,
  dimension: null,
  suffix: "",
} as const;

describe("metric card routes", () => {
  it("adds a card with a trimmed metric, no dimension and no suffix by default, and answers 409 when the app already has 12", async () => {
    {
      reach();
      const create = spyOn(metricCardDAO, "create").mockResolvedValue(row);
      const response = await call("POST", cards, {
        ...spec,
        metric: " queue_depth ",
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(row);
      expect(create).toHaveBeenCalledWith(appId, {
        ...spec,
        dimension: null,
        suffix: "",
      });
    }
    {
      mock.clearAllMocks();
      reach();
      spyOn(metricCardDAO, "create").mockResolvedValue(undefined);
      const response = await call("POST", cards, spec);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: "An app has at most 12 metric cards",
      });
    }
  });

  it("rejects a bad card (400) without writing", async () => {
    reach();
    const create = spyOn(metricCardDAO, "create");
    const update = spyOn(metricCardDAO, "update");
    for (const body of [
      { ...spec, metric: "  " },
      { ...spec, dimension: "d".repeat(201) },
      { ...spec, summary: "p42" },
      { ...spec, format: "color" },
      { ...spec, suffix: "s".repeat(21) },
      { ...spec, color: "red" },
    ])
      expect((await call("POST", cards, body)).status).toBe(400);
    for (const body of [
      { summary: "p42" },
      { color: "red" },
      { position: "1" },
    ])
      expect((await call("PATCH", `${cards}/${cardId}`, body)).status).toBe(
        400,
      );
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("edits a card of the app or answers 404, removes one with an empty 200 also when it is gone, and lists and resets the app's cards", async () => {
    {
      reach();
      const update = spyOn(metricCardDAO, "update").mockResolvedValue({
        ...row,
        label: "Depth",
        position: 2.5,
      });
      const patch = { label: "Depth", position: 2.5 };
      expect((await call("PATCH", `${cards}/${cardId}`, patch)).status).toBe(200);
      expect(update).toHaveBeenCalledWith(appId, cardId, patch);
      update.mockResolvedValue(undefined);
      expect((await call("PATCH", `${cards}/${cardId}`, patch)).status).toBe(404);
    }
    {
      mock.clearAllMocks();
      reach();
      const remove = spyOn(metricCardDAO, "delete").mockResolvedValue(
        [] as never,
      );
      for (let i = 0; i < 2; i++) {
        const response = await call("DELETE", `${cards}/${cardId}`);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("");
      }
      expect(remove).toHaveBeenCalledWith(appId, cardId);
    }
    {
      mock.clearAllMocks();
      reach();
      spyOn(metricCardDAO, "list").mockResolvedValue([row]);
      const reset = spyOn(metricCardDAO, "reset").mockResolvedValue([]);
      expect(await (await call("GET", cards)).json()).toEqual([row]);
      expect((await call("POST", `${cards}/reset`)).status).toBe(200);
      expect(reset).toHaveBeenCalledWith(appId);
    }
  });

  it("lets a reader list the cards but not change them (403)", async () => {
    reach(false);
    spyOn(metricCardDAO, "list").mockResolvedValue([row]);
    const create = spyOn(metricCardDAO, "create");
    const reset = spyOn(metricCardDAO, "reset");
    expect((await call("GET", cards)).status).toBe(200);
    expect((await call("POST", cards, spec)).status).toBe(403);
    expect((await call("POST", `${cards}/reset`)).status).toBe(403);
    expect(
      (await call("PATCH", `${cards}/${cardId}`, { label: "x" })).status,
    ).toBe(403);
    expect(create).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
  });
});
