import { afterEach, describe, expect, it } from "bun:test";
import { checkJiraAccess, findJiraBugTypeId, findJiraTicket, listJiraProjects } from "../jira";

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});

const access = { siteUrl: "https://acme.atlassian.net", email: "ops@acme.com", apiToken: "jira-token-secret" };
const issueId = "2f1c7d1e-0000-7000-8000-000000000001";

function answer(body: unknown, status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return calls;
}

const basic = `Basic ${Buffer.from("ops@acme.com:jira-token-secret").toString("base64")}`;

describe("Jira requests", () => {
  it("checks the access with myself and a Basic authorization", async () => {
    const calls = answer({ accountId: "a" });

    await checkJiraAccess(access);

    expect(calls[0]?.url).toBe("https://acme.atlassian.net/rest/api/3/myself");
    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBe(basic);
  });

  it("lists the projects", async () => {
    const calls = answer({ values: [{ id: "10000", key: "OPS", name: "Ops", extra: 1 }] });

    expect(await listJiraProjects(access)).toEqual([{ id: "10000", key: "OPS", name: "Ops" }]);
    expect(calls[0]?.url).toBe("https://acme.atlassian.net/rest/api/3/project/search?maxResults=100&startAt=0");
  });

  it("walks every page of projects", async () => {
    const urls: string[] = [];
    const pages = [
      { values: [{ id: "1", key: "A", name: "A" }], isLast: false, startAt: 0, maxResults: 50 },
      { values: [{ id: "2", key: "B", name: "B" }], isLast: true, startAt: 50, maxResults: 50 },
    ];
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      return Response.json(pages[urls.length - 1]);
    }) as unknown as typeof fetch;

    expect((await listJiraProjects(access)).map(({ key }) => key)).toEqual(["A", "B"]);
    expect(urls[1]).toContain("startAt=50");
  });

  it("stops after 10 pages of projects", async () => {
    let asked = 0;
    globalThis.fetch = (async () => {
      asked++;
      return Response.json({ values: [{ id: String(asked), key: "K", name: "N" }], isLast: false, startAt: 0, maxResults: 1 });
    }) as unknown as typeof fetch;

    expect(await listJiraProjects(access)).toHaveLength(10);
    expect(asked).toBe(10);
  });

  it("finds the id of the Bug issue type, not a sub-task or another name", async () => {
    const calls = answer([
      { id: "1", name: "Task", subtask: false },
      { id: "2", name: "Bug sub-task", subtask: true },
      { id: "3", name: "bug", subtask: true },
      { id: "10004", name: "Bug", subtask: false },
    ]);

    expect(await findJiraBugTypeId(access)).toBe("10004");
    expect(calls[0]?.url).toBe("https://acme.atlassian.net/rest/api/3/issuetype");

    answer([{ id: "1", name: "Task", subtask: false }]);
    expect(await findJiraBugTypeId(access)).toBeUndefined();
    answer({ not: "a list" });
    expect(await findJiraBugTypeId(access)).toBeUndefined();
  });
});

describe("findJiraTicket", () => {
  it("searches the description for the issue id as a phrase", async () => {
    const calls = answer({ issues: [{ key: "OPS-12" }] });

    await findJiraTicket(access, issueId);

    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe("https://acme.atlassian.net/rest/api/3/search/jql");
    expect(url.searchParams.get("jql")).toBe(`description ~ "\\"${issueId}\\""`);
    expect(url.searchParams.get("maxResults")).toBe("1");
    expect(url.searchParams.get("fields")).toBe("key");
  });

  it("escapes quotes and backslashes in the id", async () => {
    const calls = answer({ issues: [] });

    await findJiraTicket(access, 'a"b\\c');

    expect(new URL(calls[0]!.url).searchParams.get("jql")).toBe('description ~ "\\"a\\\\\\"b\\\\\\\\c\\""');
  });

  it("returns the ticket key and its browse url, or null", async () => {
    answer({ issues: [{ key: "OPS-12" }] });
    expect(await findJiraTicket(access, issueId)).toEqual({
      identifier: "OPS-12",
      url: "https://acme.atlassian.net/browse/OPS-12",
    });
    answer({ issues: [] });
    expect(await findJiraTicket(access, issueId)).toBeNull();
    answer({ issues: [{}] });
    expect(await findJiraTicket(access, issueId)).toBeNull();
  });
});

describe("failures", () => {
  it("throw fixed messages without the token or Jira's text", async () => {
    const failures: (() => void)[] = [
      () => answer(`boom ${access.apiToken}`, 500),
      () => answer(`denied ${access.apiToken}`, 401),
      () => answer(`<html>${access.apiToken}</html>`),
      () => {
        globalThis.fetch = (async () => {
          throw new Error(`socket ${access.apiToken}`);
        }) as unknown as typeof fetch;
      },
    ];
    for (const fail of failures) {
      fail();
      for (const run of [
        () => checkJiraAccess(access),
        () => listJiraProjects(access),
        () => findJiraBugTypeId(access),
        () => findJiraTicket(access, issueId),
      ]) {
        const error = await run().then(
          () => undefined,
          (cause: Error) => cause,
        );
        expect(error).toBeInstanceOf(Error);
        expect(error!.message).not.toContain(access.apiToken);
        expect(error!.message).toMatch(/^Jira /);
      }
    }
  });
});
