import { expect, test, mock } from "bun:test";
import type { ServerMetadata } from "openid-client";
import { renderPage } from "../../frontend/server";

const render = async (env: Record<string, string | undefined>, metadata?: ServerMetadata, url = "http://localhost/overview") => {
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await renderPage(url, metadata);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
};

test("renders the requested page with escaped public runtime configuration, deep links and the login callback, and the frontend self-tracking DSN only when it is set", async () => {
  {
    const response = await render({
      OIDC_CLIENT_ID: 'client"/><script>bad()</script>',
      OIDC_CLIENT_SECRET: "private-secret",
    });
    const html = await response.text();
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(html).toContain("Projects");
    expect(html).toContain("Loading projects");
    expect(html).toContain("OIDC_CLIENT_ID");
    expect(html).not.toContain('<script>bad()</script>');
    expect(html).not.toContain("private-secret");
    expect(html).toContain('/assets/main.js');
  }
  {
    mock.clearAllMocks();
    for (const path of ["/auth/callback?code=example", "/settings/permissions", "/projects/0190f5a0-0000-7000-8000-000000000001"]) {
      const response = await render({}, undefined, `http://localhost${path}`);
      expect(await response.text()).toContain('id="root"');
    }
  }
  {
    mock.clearAllMocks();
    const html = await (
      await render({ SENTRY_DSN_FRONTEND: "http://k@h/1" })
    ).text();
    expect(html).toContain('<meta data-oidc="" name="SENTRY_DSN_FRONTEND" content="http://k@h/1"/>');
  }
  {
    mock.clearAllMocks();
    const html = await (await render({ SENTRY_DSN_FRONTEND: undefined })).text();
    expect(html).not.toContain("SENTRY_DSN_FRONTEND");
  }
});

const metadata = {
  issuer: "https://idp.test",
  authorization_endpoint: "https://idp.test/auth?x=1",
  token_endpoint: "https://idp.test/token",
  jwks_uri: "https://idp.test/certs",
  authorization_response_iss_parameter_supported: true,
};
const signIn = { OIDC_CLIENT_ID: "client", OIDC_SCOPES: "offline_access groups" };

const signInScript = async (env: Record<string, string>, discovered: typeof metadata | undefined = metadata) =>
  /<script>([^<]*benemetrics\.credential[^<]*)<\/script>/.exec(
    await (await render(env, discovered)).text(),
  )?.[1];

const runSignInScript = async (
  script: string,
  session: { credential?: string; expires?: number; refresh?: string } = {},
  url = "http://localhost/projects?tab=1#top",
) => {
  const storage = new Map<string, string>();
  const keys = { "benemetrics.credential": session.credential, "benemetrics.expires": session.expires, "benemetrics.refresh": session.refresh };
  for (const [key, value] of Object.entries(keys)) if (value !== undefined) storage.set(key, String(value));
  const classes = new Set<string>();
  const { pathname, search, hash, origin } = new URL(url);
  const visited = Promise.withResolvers<string | null>();
  const listeners: Record<string, (event: { persisted: boolean }) => void> = {};
  const reloaded = { count: 0 };
  const window = {
    signIn: undefined as (() => Promise<boolean>) | undefined,
    addEventListener: (name: string, listener: (event: { persisted: boolean }) => void) => void (listeners[name] = listener),
  };
  new Function("document", "sessionStorage", "location", "crypto", "window", script)(
    { documentElement: { classList: { add: (name: string) => classes.add(name) } } },
    { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
    { pathname, search, hash, origin, assign: (to: string) => visited.resolve(to), reload: () => reloaded.count++ },
    crypto,
    window,
  );
  const destination = await Promise.race([visited.promise, Bun.sleep(50).then(() => null)]);
  return { classes, storage, destination, window, listeners, reloaded };
};

test("the page injects the provider's metadata for the browser, and none when it cannot start a login", async () => {
  {
    const html = await (await render(signIn, metadata)).text();
    const content = /name="OIDC_METADATA" content="([^"]*)"/.exec(html)![1]!.replaceAll("&quot;", '"');
    expect(JSON.parse(content)).toEqual({
      issuer: "https://idp.test",
      token_endpoint: "https://idp.test/token",
      authorization_response_iss_parameter_supported: true,
    });
  }
  {
    mock.clearAllMocks();
    const { authorization_endpoint: _, ...withoutAuthorization } = metadata;
    expect(await (await render(signIn, withoutAuthorization)).text()).not.toContain("OIDC_METADATA");
    expect(await (await render({ OIDC_CLIENT_ID: undefined }, metadata)).text()).not.toContain("OIDC_METADATA");
  }
});

test("signIn: a failed one is not remembered, one called again while the redirect is under way keeps the same state and verifier, and it exists even when session storage cannot be read", async () => {
  {
    const script = (await signInScript(signIn))!;
    let attempts = 0;
    const flaky = {
      getRandomValues: crypto.getRandomValues.bind(crypto),
      subtle: {
        digest: (...args: Parameters<typeof crypto.subtle.digest>) =>
          ++attempts === 1 ? Promise.reject(new Error("no")) : crypto.subtle.digest(...args),
      },
    };
    const window: { signIn?: () => Promise<boolean> } = {};
    const visited: string[] = [];
    new Function("document", "sessionStorage", "location", "crypto", "window", script)(
      { documentElement: { classList: { add() {} } } },
      { getItem: () => "h.p.s", setItem() {} },
      { pathname: "/", search: "", hash: "", origin: "http://localhost", assign: (to: string) => visited.push(to) },
      flaky,
      { ...window, addEventListener() {}, set signIn(value: () => Promise<boolean>) { window.signIn = value; } },
    );
    await expect(window.signIn!()).rejects.toThrow("no");
    expect(await window.signIn!()).toBe(true);
    expect(visited).toHaveLength(1);
  }
  {
    mock.clearAllMocks();
    const { window, storage, destination } = await runSignInScript((await signInScript(signIn))!);
    const state = storage.get("benemetrics.oidc.state");
    const verifier = storage.get("benemetrics.oidc.verifier");
    expect(destination).toContain("https://idp.test/auth");
    expect(await window.signIn!()).toBe(true);
    expect(storage.get("benemetrics.oidc.state")).toBe(state!);
    expect(storage.get("benemetrics.oidc.verifier")).toBe(verifier!);
  }
  {
    mock.clearAllMocks();
    const script = (await signInScript(signIn))!;
    const window: { signIn?: unknown } = {};
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      get: () => {
        throw new Error("blocked");
      },
    });
    try {
      new Function("document", "location", "crypto", "window", script)(
        { documentElement: { classList: { add() {} } } },
        { pathname: "/", search: "", hash: "", origin: "http://localhost", assign() {} },
        crypto,
        window,
      );
    } finally {
      delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
    expect(typeof window.signIn).toBe("function");
  }
});

test("a page restored from the back/forward cache while leaving reloads, instead of keeping the splash", async () => {
  const { listeners, reloaded } = await runSignInScript((await signInScript(signIn))!);
  listeners.pageshow!({ persisted: false });
  expect(reloaded.count).toBe(0);
  listeners.pageshow!({ persisted: true });
  expect(reloaded.count).toBe(1);
});

test("the head script leaves signIn for the app, which uses it again for a 401 or a sign out", async () => {
  const { window, destination } = await runSignInScript((await signInScript(signIn))!, { credential: "h.p.s" });
  expect(destination).toBeNull();
  expect(await window.signIn!()).toBe(true);
});

test("a signed-out visitor, an unmatched route and an expired token with no refresh token are sent to the provider from the head, with PKCE and a way back", async () => {
  {
    const { classes, storage, destination } = await runSignInScript((await signInScript(signIn))!);
    expect(classes.has("signing-in")).toBe(true);
    const url = new URL(destination!);
    expect(`${url.origin}${url.pathname}`).toBe("https://idp.test/auth");
    expect(url.searchParams.get("x")).toBe("1");
    expect(url.searchParams.get("client_id")).toBe("client");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost/auth/callback");
    expect(url.searchParams.get("scope")).toBe("openid groups offline_access");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const verifier = storage.get("benemetrics.oidc.verifier")!;
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    expect(url.searchParams.get("code_challenge")).toBe(Buffer.from(digest).toString("base64url"));
    expect(url.searchParams.get("state")).toBe(storage.get("benemetrics.oidc.state")!);
    expect(storage.get("benemetrics.oidc.returnTo")).toBe("/projects?tab=1#top");
  }
  {
    mock.clearAllMocks();
    const { destination } = await runSignInScript((await signInScript(signIn))!, {}, "http://localhost/nope");
    expect(destination).toContain("https://idp.test/auth");
  }
  {
    mock.clearAllMocks();
    const { destination } = await runSignInScript((await signInScript(signIn))!, { credential: "h.p.s", expires: Date.now() - 1000 });
    expect(destination).toContain("https://idp.test/auth");
  }
});

test("a live token leaves the page alone, and an expired one with a refresh token shows the splash while the app swaps it, without leaving", async () => {
  {
    const script = (await signInScript(signIn))!;
    for (const session of [{ credential: "h.p.s" }, { credential: "h.p.s", expires: Date.now() + 3_600_000 }]) {
      const { classes, destination } = await runSignInScript(script, session);
      expect(classes.size).toBe(0);
      expect(destination).toBeNull();
    }
  }
  {
    mock.clearAllMocks();
    const { classes, destination } = await runSignInScript((await signInScript(signIn))!, {
      credential: "h.p.s",
      expires: Date.now() - 1000,
      refresh: "r",
    });
    expect(classes.has("signing-in")).toBe(true);
    expect(destination).toBeNull();
  }
});

test("the login callback and a provider error show the splash without looping to the provider, and signIn does nothing after a provider error", async () => {
  {
    const script = (await signInScript(signIn))!;
    for (const url of ["http://localhost/auth/callback?code=c&state=s", "http://localhost/?auth_error=1"]) {
      const { classes, destination } = await runSignInScript(script, {}, url);
      expect(classes.has("signing-in")).toBe(true);
      expect(destination).toBeNull();
    }
  }
  {
    mock.clearAllMocks();
    const { window, destination } = await runSignInScript((await signInScript(signIn))!, { credential: "h.p.s" }, "http://localhost/?auth_error=1");
    expect(await window.signIn!()).toBe(false);
    expect(destination).toBeNull();
  }
});

test("renders no sign-in script when sign-in is not configured, carries a splash with the logo and name outside the app root when it is, and a provider value cannot close the script tag", async () => {
  {
    expect(await signInScript({})).toBeUndefined();
    expect(await (await render(signIn)).text()).not.toContain("benemetrics.credential");
  }
  {
    mock.clearAllMocks();
    const html = await (await render(signIn, metadata)).text();
    expect(html).toMatch(/<div id="splash"[^>]*>.*<svg.*benemetrics.*<\/div><div id="root">/s);
    expect(await (await render({})).text()).not.toContain("splash");
  }
  {
    mock.clearAllMocks();
    const html = await (await render(signIn, { ...metadata, authorization_endpoint: "https://idp.test/</script><b>" })).text();
    expect(html).not.toContain("<b>");
  }
});
