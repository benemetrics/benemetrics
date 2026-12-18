import type { Platform } from "shared/apps";
import { bundles, envelope, hex, logConfig } from "./payloads";
import { artifactBundle } from "./sourcemaps";

export const arg = (name: string, fallback: string) => {
  const at = Bun.argv.indexOf(`--${name}`);
  return at > 0 ? (Bun.argv[at + 1] ?? fallback) : fallback;
};

export interface DemoApp {
  id: string;
  name: string;
  platform: Platform;
  publicKey: string;
}

const demoApps: { name: string; platform: Platform }[] = [
  { name: "Storefront", platform: "frontend" },
  { name: "Orders API", platform: "backend" },
  { name: "Shop Android", platform: "mobile" },
  { name: "Ops logs and metrics", platform: "service" },
];

async function signIn(base: string, username: string, password: string): Promise<string> {
  const page = await (await fetch(base)).text();
  const meta = (name: string) => page.match(new RegExp(`name="${name}" content="([^"]*)"`))?.[1];
  const issuer = (JSON.parse(meta("OIDC_METADATA")?.replaceAll("&quot;", '"') ?? "{}") as { issuer?: string }).issuer;
  const clientId = meta("OIDC_CLIENT_ID");
  if (!issuer || !clientId) throw new Error(`${base} advertises no OIDC provider`);
  const config = (await (await fetch(`${issuer}/.well-known/openid-configuration`)).json()) as {
    authorization_endpoint: string;
    token_endpoint: string;
  };
  const verifier = hex(32);
  const challenge = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
  const redirectUri = `${base}/auth/callback`;
  const authorize = new URL(config.authorization_endpoint);
  authorize.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    scope: "openid groups",
    redirect_uri: redirectUri,
    state: hex(8),
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  const login = await fetch(authorize, { redirect: "manual" });
  const cookie = login.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  const action = (await login.text()).match(/action="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
  if (!action) throw new Error("Keycloak's login form was not found");
  const submitted = await fetch(action, {
    method: "POST",
    redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username, password, credentialId: "" }),
  });
  const code = new URL(submitted.headers.get("location") ?? "http://none").searchParams.get("code");
  if (!code) throw new Error(`Sign-in as ${username} was refused`);
  const tokens = (await (
    await fetch(config.token_endpoint, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
      }),
    })
  ).json()) as { id_token?: string };
  if (!tokens.id_token) throw new Error("The token request returned no ID token");
  return tokens.id_token;
}

export async function connect(base: string, username: string, password: string) {
  const token = await signIn(base, username, password);
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  };
}

export type Api = Awaited<ReturnType<typeof connect>>;

export async function uploadSourceMaps(base: string, api: Api, app: DemoApp & { platform: "frontend" | "backend" }) {
  const { token } = await api<{ token: string }>("POST", `/api/apps/${app.id}/source-map-token/rotate`);
  const bundle = artifactBundle(bundles[app.platform]);
  const checksum = new Bun.CryptoHasher("sha1").update(bundle).digest("hex");
  const headers = { authorization: `Bearer ${token}` };
  const upload = `${base}/api/0/organizations/demo`;
  const form = new FormData();
  form.append("file", new File([bundle], checksum));
  const chunk = await fetch(`${upload}/chunk-upload/`, { method: "POST", headers, body: form });
  if (!chunk.ok) throw new Error(`${app.name} chunk upload: ${chunk.status} ${await chunk.text()}`);
  for (const version of ["2.3.9", "2.4.0", "2.4.1"]) {
    const assembled = await fetch(`${upload}/artifactbundle/assemble/`, {
      method: "POST",
      headers,
      body: JSON.stringify({ checksum, chunks: [checksum], version }),
    });
    const state = (await assembled.json()) as { state: string; detail?: string };
    if (state.state !== "ok") throw new Error(`${app.name} ${version} source maps: ${state.state} ${state.detail ?? ""}`);
  }
}

export async function ensureDemo(api: Api) {
  const projects = await api<{ id: string; name: string }[]>("GET", "/api/projects?limit=100");
  const project =
    projects.find(({ name }) => name === "Demo Shop") ??
    (await api<{ id: string }>("POST", "/api/projects", {
      name: "Demo Shop",
      description: "Seeded by scripts/demo: errors, transactions, sessions, logs and replays.",
    }));
  const existing = await api<{ id: string; name: string }[]>(
    "GET",
    `/api/projects/${project.id}/apps?limit=48`,
  );
  const apps: DemoApp[] = [];
  for (const { name, platform } of demoApps) {
    const found =
      existing.find((app) => app.name === name) ??
      (await api<{ id: string }>("POST", `/api/projects/${project.id}/apps`, { name, platform }));
    apps.push({
      ...(await api<DemoApp>("GET", `/api/apps/${found.id}`)),
      name,
      platform,
    });
  }
  const service = apps.find(({ platform }) => platform === "service")!;
  await api("PUT", `/api/apps/${service.id}/log-config`, logConfig);
  return { projectId: project.id, apps };
}

export async function send(
  base: string,
  app: DemoApp,
  body: { items: { type: string; payload: unknown }[] } | { lines: string[] } | { metrics: string },
) {
  const [path, text] =
    "items" in body
      ? ["envelope/", envelope(body.items)]
      : "lines" in body
        ? ["logs", body.lines.join("\n")]
        : ["metrics", body.metrics];
  const response = await fetch(`${base}/api/1/${path}`, {
    method: "POST",
    headers: {
      "x-sentry-auth": `Sentry sentry_key=${app.publicKey}, sentry_version=7`,
      "content-type": "application/x-sentry-envelope",
    },
    body: text,
  });
  if (!response.ok) throw new Error(`${app.name} ${path}: ${response.status} ${await response.text()}`);
}
