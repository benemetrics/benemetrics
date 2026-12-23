import {
  afterEach, describe, expect, it,
  mock,
} from "bun:test";
import { checkLinearAccess, findLinearTicket, listLinearTeams } from "../linear";

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});

const issueId = "2f1c7d1e-0000-7000-8000-000000000001";
const key = "lin_api_secret";

function answer(body: unknown, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return calls;
}

const found = (node: unknown) => ({ data: { issues: { nodes: node === undefined ? [] : [node] } } });

describe("findLinearTicket", () => {
  it("searches Linear for the issue id with the key as the authorization", async () => {
    const calls = answer(found({ identifier: "ENG-7", url: "https://linear.app/x/issue/ENG-7" }));

    await findLinearTicket(key, issueId);

    const [call] = calls;
    expect(call?.url).toBe("https://api.linear.app/graphql");
    expect(call?.init.method).toBe("POST");
    expect((call?.init.headers as Record<string, string>)["Authorization"]).toBe(key);
    const body = JSON.parse(String(call?.init.body));
    expect(body.query).toContain("contains");
    expect(body.variables).toEqual({ id: issueId });
  });

  it("returns the ticket Linear finds, or null when it finds nothing or a node without an identifier or url", async () => {
    {
      answer(found({ identifier: "ENG-7", url: "https://linear.app/x/issue/ENG-7" }));

      expect(await findLinearTicket(key, issueId)).toEqual({
        identifier: "ENG-7",
        url: "https://linear.app/x/issue/ENG-7",
      });
    }
    {
      mock.clearAllMocks();
      answer(found(undefined));
      expect(await findLinearTicket(key, issueId)).toBeNull();
      answer(found({ identifier: "ENG-7" }));
      expect(await findLinearTicket(key, issueId)).toBeNull();
      answer(found({ url: "https://linear.app/x" }));
      expect(await findLinearTicket(key, issueId)).toBeNull();
    }
  });

  it("throws without the key or the response text on a non-2xx, a GraphQL errors body and a rejected fetch", async () => {
    const failures: (() => void)[] = [
      () => answer(`boom ${key}`, 500),
      () => answer({ errors: [{ message: `denied ${key}` }] }),
      () => {
        globalThis.fetch = (async () => {
          throw new Error(`network ${key}`);
        }) as unknown as typeof fetch;
      },
    ];
    for (const arrange of failures) {
      arrange();
      const error = await findLinearTicket(key, issueId).then(
        () => undefined,
        (cause: unknown) => cause as Error,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).not.toContain(key);
      expect(error?.message).not.toContain("boom");
      expect(error?.message).not.toContain("denied");
    }
  });
});

describe("listLinearTeams", () => {
  it("asks for the teams with the key as the authorization and returns id, key and name, none when Linear sends none", async () => {
    {
      const calls = answer({ data: { teams: { nodes: [{ id: "t1", key: "ENG", name: "Engineering", extra: 1 }] } } });

      expect(await listLinearTeams(key)).toEqual([{ id: "t1", key: "ENG", name: "Engineering" }]);

      const [call] = calls;
      expect(call?.url).toBe("https://api.linear.app/graphql");
      expect((call?.init.headers as Record<string, string>)["Authorization"]).toBe(key);
      expect(JSON.parse(String(call?.init.body)).query).toContain("teams");
    }
    {
      mock.clearAllMocks();
      answer({ data: { teams: { nodes: [] } } });
      expect(await listLinearTeams(key)).toEqual([]);
      answer({ data: {} });
      expect(await listLinearTeams(key)).toEqual([]);
    }
  });

  it("throws fixed messages without the key or Linear's text", async () => {
    const failures: (() => void)[] = [
      () => answer(`boom ${key}`, 500),
      () => answer(`denied ${key}`, 401),
      () => answer(`<html>${key}</html>`),
      () => answer({ errors: [{ message: `denied ${key}` }] }),
      () => {
        globalThis.fetch = (async () => {
          throw new Error(`network ${key}`);
        }) as unknown as typeof fetch;
      },
    ];
    for (const arrange of failures) {
      arrange();
      const error = await listLinearTeams(key).then(
        () => undefined,
        (cause: unknown) => cause as Error,
      );
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).not.toContain(key);
      expect(error?.message).not.toContain("boom");
      expect(error?.message).not.toContain("denied");
    }
  });
});

describe("checkLinearAccess", () => {
  it("asks Linear who the key belongs to, and throws when Linear refuses it", async () => {
    const calls = answer({ data: { viewer: { id: "u1" } } });
    await checkLinearAccess(key);
    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBe(key);
    expect(JSON.parse(String(calls[0]?.init.body)).query).toContain("viewer");

    answer({ errors: [{ message: "bad key" }] }, 400);
    await expect(checkLinearAccess(key)).rejects.toThrow("Linear responded with status 400");
  });
});
