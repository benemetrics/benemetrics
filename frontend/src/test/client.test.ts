import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const { ApiError, setSessionTokens, setUnauthorizedHandler } = await import("../lib/api");
const { abortable, call, client } = await import("../lib/client");

const realFetch = globalThis.fetch;
const requests: Request[] = [];

const answer = (...responses: Array<Response | Error>) => {
  requests.length = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(new Request(new URL(String(input), "http://localhost"), init));
    const next = responses.shift()!;
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
};

afterEach(() => {
  globalThis.fetch = realFetch;
  setUnauthorizedHandler(null);
  setSessionTokens({ idToken: null });
});

const projects = () => call(client.api.projects.get());

it("throws an ApiError with the status and the message the API sent", async () => {
  answer(Response.json({ error: "Project not found" }, { status: 404 }));
  const error = await projects().catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 404, message: "Project not found" });
});

it("names the status and its text when the error body is not JSON", async () => {
  answer(new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" }));
  expect(await projects().catch((cause: Error) => cause.message)).toBe("502 Bad Gateway");
});

it("keeps the network error's message", async () => {
  answer(new TypeError("Failed to fetch"));
  expect(await projects().catch((cause: Error) => cause.message)).toBe("Failed to fetch");
});

it("sends the session's bearer token", async () => {
  setSessionTokens({ idToken: "token-1" });
  answer(Response.json([]));
  await projects();
  expect(requests[0]?.headers.get("authorization")).toBe("Bearer token-1");
});

it("refreshes the session on a 401 and sends the request again", async () => {
  setSessionTokens({ idToken: "old" });
  setUnauthorizedHandler(async () => {
    setSessionTokens({ idToken: "new" });
    return true;
  });
  answer(new Response(null, { status: 401 }), Response.json([{ id: "p" }]));
  expect(await projects()).toHaveLength(1);
  expect(requests.map((request) => request.headers.get("authorization"))).toEqual([
    "Bearer old",
    "Bearer new",
  ]);
});

it("answers a delete with an empty body", async () => {
  answer(new Response(null, { status: 200 }));
  const id = crypto.randomUUID();
  expect(await call(client.api.projects({ projectId: id }).delete())).toBeFalsy();
  expect(requests[0]).toMatchObject({ method: "DELETE" });
});

it("cancels a request through the abort signal", async () => {
  const controller = new AbortController();
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    return new Promise<Response>((_resolve, reject) =>
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
    );
  }) as typeof fetch;
  const pending = call(client.api.projects.get(abortable(controller.signal)));
  controller.abort();
  expect(await pending.catch((cause: Error) => cause)).toBeInstanceOf(ApiError);
});
