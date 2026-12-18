import { expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://app.test/projects" });
for (const [name, content] of [
  ["OIDC_ISSUER", "https://idp.test/realms/r"],
  ["OIDC_CLIENT_ID", "benemetrics"],
]) {
  const meta = document.createElement("meta");
  meta.setAttribute("data-oidc", "");
  meta.name = name!;
  meta.content = content!;
  document.head.append(meta);
}

const idToken = (secondsLeft: number) =>
  `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + secondsLeft }))}.s`;

const grants: string[] = [];
let issued = idToken(0);
mock.module("openid-client", () => ({
  None: () => undefined,
  allowInsecureRequests: () => {},
  discovery: async () => ({}),
  refreshTokenGrant: async (_configuration: unknown, refreshToken: string) => {
    grants.push(refreshToken);
    return { id_token: issued, refresh_token: "r2", expiresIn: () => undefined };
  },
}));

const { bootstrapOidc } = await import("@/lib/oidc");
const { getRefreshToken, getToken, setSessionTokens } = await import("@/lib/api");

async function startSession(secondsLeft: number) {
  grants.length = 0;
  setSessionTokens({ idToken: idToken(secondsLeft), refreshToken: "r1" });
  const timers: { handler: () => void; delay: number }[] = [];
  const setTimeoutOf = globalThis.setTimeout;
  globalThis.setTimeout = ((handler: () => void, delay = 0) => {
    timers.push({ handler, delay });
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    expect(await bootstrapOidc()).toBeUndefined();
  } finally {
    globalThis.setTimeout = setTimeoutOf;
  }
  return timers;
}

it("swaps the tokens in the background 15 seconds before the ID token expires", async () => {
  const timers = await startSession(3600);
  expect(timers).toHaveLength(1);
  expect(timers[0]!.delay).toBeGreaterThan(3_580_000);
  expect(timers[0]!.delay).toBeLessThanOrEqual(3_585_000);
  expect(grants).toEqual([]);

  issued = idToken(7200);
  const setTimeoutOf = globalThis.setTimeout;
  const next: number[] = [];
  globalThis.setTimeout = ((_handler: () => void, delay = 0) => {
    next.push(delay);
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    await timers[0]!.handler();
    await new Promise((resolve) => setTimeoutOf(resolve, 10));
  } finally {
    globalThis.setTimeout = setTimeoutOf;
  }
  expect(grants).toEqual(["r1"]);
  expect(getToken()).toBe(issued);
  expect(getRefreshToken()).toBe("r2");
  expect(next).toHaveLength(1);
});

it("stops swapping when the provider returns no newer token", async () => {
  const timers = await startSession(3600);
  issued = getToken()!;
  const setTimeoutOf = globalThis.setTimeout;
  const next: number[] = [];
  globalThis.setTimeout = ((_handler: () => void, delay = 0) => {
    next.push(delay);
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    await timers[0]!.handler();
    await new Promise((resolve) => setTimeoutOf(resolve, 10));
  } finally {
    globalThis.setTimeout = setTimeoutOf;
  }
  expect(grants).toEqual(["r1"]);
  expect(next).toHaveLength(0);
});

it("schedules nothing without a refresh token", async () => {
  setSessionTokens({ idToken: idToken(3600) });
  const timers: number[] = [];
  const setTimeoutOf = globalThis.setTimeout;
  globalThis.setTimeout = ((_handler: () => void, delay = 0) => {
    timers.push(delay);
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    await bootstrapOidc();
  } finally {
    globalThis.setTimeout = setTimeoutOf;
  }
  expect(timers).toHaveLength(0);
});
