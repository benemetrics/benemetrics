import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const { renderHook, waitFor } = await import("@testing-library/react");
const { useReplay } = await import("../hooks/use-replay");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

it("keeps a replay id from leaving the replays route", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return Response.json({ available: false, segments: [], nextCursor: null, hasMore: false });
  }) as typeof fetch;
  const appId = crypto.randomUUID();
  const { result } = renderHook(() => useReplay(appId, "../../projects?x=#", true));
  await waitFor(() => expect(result.current.state).toBe("missing"));
  const url = new URL(urls[0]!, "http://localhost");
  expect(url.pathname).toBe(`/api/apps/${appId}/replays/..%2F..%2Fprojects%3Fx%3D%23`);
});

it("is ready with the first segment while the others are still being fetched", async () => {
  let releaseSecond: (() => void) | undefined;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/replays/"))
      return Response.json({
        available: true,
        segments: [{ url: "http://store/1" }, { url: "http://store/2" }],
        nextCursor: null,
        hasMore: false,
      });
    if (url.endsWith("/1")) return Response.json([{ id: 1 }, { id: 2 }]);
    return new Promise<Response>((resolve) => {
      releaseSecond = () => resolve(Response.json([{ id: 3 }]));
    });
  }) as typeof fetch;
  const { result } = renderHook(() => useReplay("app-1", "r1", true));
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(result.current.events).toEqual([{ id: 1 }, { id: 2 }]);
  await waitFor(() => expect(releaseSecond).toBeDefined());
  releaseSecond!();
  await waitFor(() => expect(result.current.events).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]));
  expect(result.current.state).toBe("ready");
});

it("keeps what it has when a later segment fails", async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/replays/"))
      return Response.json({
        available: true,
        segments: [{ url: "http://store/1" }, { url: "http://store/2" }],
        nextCursor: null,
        hasMore: false,
      });
    if (url.endsWith("/1")) return Response.json([{ id: 1 }, { id: 2 }]);
    return new Response(null, { status: 500 });
  }) as typeof fetch;
  const { result } = renderHook(() => useReplay("app-1", "r1", true));
  await waitFor(() => expect(result.current.state).toBe("ready"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(result.current.state).toBe("ready");
  expect(result.current.events).toHaveLength(2);
});
