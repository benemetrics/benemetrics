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
