/**
 * API Test: Event retention (Settings → Event retention).
 *
 * The retention TTL lives on the ClickHouse events table: the admin reads
 * the live value back from the table definition and changes it. Boot seeds
 * the default only when the table carries no TTL, so an admin change is
 * never overwritten.
 *
 * Runs in-process through app.handle (no listener, no port).
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { oidcProvider } from "e2e/oidc-provider";
import { TEST_ORIGIN, makeApiRequest, json, uniq } from "./test-helpers";
const adminRequest = makeApiRequest(() => TEST_ORIGIN);

interface TtlResponse {
  events: {
    table: string;
    expression: string;
    interval: { amount: number; unit: string } | null;
  };
  /** Present on PUT: the S3 follow-up failed after ClickHouse was updated. */
  s3Error?: string | null;
}

describe("Event retention TTL", () => {
  // The TTL lives in the shared ClickHouse table, so an interrupted run (or
  // another suite) can leave it changed; start from the default.
  beforeAll(async () => {
    await adminRequest("PUT", "/api/settings/events-ttl", {
      amount: 1,
      unit: "month",
    });
  });

  it("reads the live TTL back from the table definition", async () => {
    const response = await adminRequest("GET", "/api/settings/events-ttl");
    expect(response.status).toBe(200);

    const ttl = await json<TtlResponse>(response);
    expect(ttl.events.table).toBe("benemetrics_events");
    expect(ttl.events.interval).toEqual({ amount: 1, unit: "month" });
    expect(ttl.events.expression).toContain("toInterval");
  });

  it("changes the retention and reads the new value back", async () => {
    const updated = await adminRequest("PUT", "/api/settings/events-ttl", {
      amount: 3,
      unit: "month",
    });
    expect(updated.status).toBe(200);
    const after = await json<TtlResponse>(updated);
    expect(after.events.interval).toEqual({ amount: 3, unit: "month" });

    const read = await adminRequest("GET", "/api/settings/events-ttl");
    expect((await json<TtlResponse>(read)).events.interval).toEqual({
      amount: 3,
      unit: "month",
    });

    await adminRequest("PUT", "/api/settings/events-ttl", {
      amount: 1,
      unit: "month",
    });
  });

  it("supports the other retention units", async () => {
    const updated = await adminRequest("PUT", "/api/settings/events-ttl", {
      amount: 2,
      unit: "week",
    });
    expect(updated.status).toBe(200);
    expect((await json<TtlResponse>(updated)).events.interval).toEqual({
      amount: 2,
      unit: "week",
    });

    await adminRequest("PUT", "/api/settings/events-ttl", {
      amount: 1,
      unit: "month",
    });
  });

  it("removes the retention when the amount is zero", async () => {
    const updated = await adminRequest("PUT", "/api/settings/events-ttl", {
      amount: 0,
      unit: "month",
    });
    expect(updated.status).toBe(200);
    expect((await json<TtlResponse>(updated)).events.interval).toBeNull();

    const read = await adminRequest("GET", "/api/settings/events-ttl");
    expect((await json<TtlResponse>(read)).events.interval).toBeNull();

    await adminRequest("PUT", "/api/settings/events-ttl", {
      amount: 1,
      unit: "month",
    });
  });

  it("rejects an out-of-range retention", async () => {
    const response = await adminRequest("PUT", "/api/settings/events-ttl", {
      amount: 5000,
      unit: "month",
    });
    expect(response.status).toBe(400);
  });

  it("rejects unauthenticated reads and writes", async () => {
    const read = await adminRequest(
      "GET",
      "/api/settings/events-ttl",
      undefined,
      "",
    );
    expect(read.status).toBe(401);

    const write = await adminRequest(
      "PUT",
      "/api/settings/events-ttl",
      { amount: 2, unit: "month" },
      "",
    );
    expect(write.status).toBe(401);
  });

  it("refuses a non-admin writer (403) and keeps the retention", async () => {
    const group = `ttl-writer-${uniq()}`;
    await adminRequest("POST", "/api/permissions/rules", {
      name: group,
      group,
      projectIds: [],
      isEnabled: true,
      canWrite: true,
    });
    const token = `Bearer ${await oidcProvider.sign({
      claims: { sub: `ttl-${uniq()}`, groups: [group] },
    })}`;

    expect(
      (await adminRequest("GET", "/api/settings/events-ttl", undefined, token))
        .status,
    ).toBe(403);
    expect(
      (
        await adminRequest(
          "PUT",
          "/api/settings/events-ttl",
          { amount: 2, unit: "month" },
          token,
        )
      ).status,
    ).toBe(403);
    const read = await adminRequest("GET", "/api/settings/events-ttl");
    expect((await json<TtlResponse>(read)).events.interval).toEqual({
      amount: 1,
      unit: "month",
    });
  });
});
