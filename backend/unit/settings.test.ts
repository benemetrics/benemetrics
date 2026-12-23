/** The admin event retention route; the TTL DDL itself is integration tested. */
import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { retentionDAO } from "clickhouse";
import * as s3Ttl from "../s3-ttl";
import { call, signIn } from "./helpers";

const ttl = {
  table: "benemetrics_events",
  expression: "receivedAt + toIntervalMonth(1)",
  interval: { amount: 1, unit: "month" as const },
};

describe("event retention route", () => {
  it("reads the live TTL and sets ClickHouse first, reporting a failed S3 follow-up without failing", async () => {
    {
      signIn({ groups: ["admin"] });
      spyOn(retentionDAO, "read").mockResolvedValue(ttl);

      expect(
        await (await call("GET", "/api/settings/events-ttl")).json(),
      ).toEqual({ events: ttl });
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      const set = spyOn(retentionDAO, "set").mockResolvedValue(ttl);
      const bucket = spyOn(s3Ttl, "setBucketTtl").mockResolvedValue({
        bucket: "benemetrics",
        ttlDays: null,
        error: "denied",
      });

      const response = await call("PUT", "/api/settings/events-ttl", {
        amount: 0,
        unit: "week",
      });

      expect(await response.json()).toEqual({ events: ttl, s3Error: "denied" });
      expect(set).toHaveBeenCalledWith(0, "week");
      expect(bucket).toHaveBeenCalledWith(0, "week");
    }
  });

  it("rejects an amount out of 0..1200 or not whole, and an unknown unit (400)", async () => {
    signIn({ groups: ["admin"] });
    const set = spyOn(retentionDAO, "set");
    for (const body of [
      { amount: 1201, unit: "month" },
      { amount: -1, unit: "month" },
      { amount: 1.5, unit: "month" },
      { amount: 1, unit: "hour" },
    ])
      expect((await call("PUT", "/api/settings/events-ttl", body)).status).toBe(
        400,
      );
    expect(set).not.toHaveBeenCalled();
  });

  it("asks for a token (401) and an admin (403)", async () => {
    const body = { amount: 2, unit: "month" };
    expect((await call("GET", "/api/settings/events-ttl")).status).toBe(401);
    expect((await call("PUT", "/api/settings/events-ttl", body)).status).toBe(
      401,
    );
    signIn({ groups: ["writers"] });
    expect((await call("GET", "/api/settings/events-ttl")).status).toBe(403);
    expect((await call("PUT", "/api/settings/events-ttl", body)).status).toBe(
      403,
    );
  });
});
