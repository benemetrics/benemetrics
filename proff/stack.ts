import { $ } from "bun";
import { CLIENT_ID, ISSUER, PORTS, PROJECT } from "./lib";

const root = `${import.meta.dir}/..`;
const stress = process.env.LIMITS === "stress";
const files = ["docker-compose.yml", ...(stress ? ["docker-compose.stress.yml"] : []), "proff/compose.yml", ...(stress ? [] : ["proff/compose.unlimited.yml"]), ...(process.env.PROFILE ? ["proff/compose.profile.yml"] : [])].flatMap((f) => ["-f", f]);
const compose = ["docker", "compose", "-p", PROJECT, ...files];

const env = (extra: Record<string, string>) => ({
  ...process.env,
  PORT_POSTGRES: String(PORTS.postgres),
  PORT_VALKEY: String(PORTS.valkey),
  PORT_CLICKHOUSE: String(PORTS.clickhouse),
  PORT_NATS_MONITOR: String(PORTS.natsMonitor),
  PORT_BACKEND: String(PORTS.backend),
  PORT_KEYCLOAK: String(PORTS.keycloak),
  OIDC_ISSUER: ISSUER,
  OIDC_CLIENT_ID: CLIENT_ID,
  OIDC_ALLOW_INSECURE_HTTP: "true",
  SECRETS_ENCRYPTION_KEY: "ZGV2LW9ubHktc2VjcmV0cy1lbmNyeXB0aW9uLWtleSE=",
  ...extra,
});

export const down = () => $`${compose} down -v --remove-orphans`.cwd(root).env(env({})).quiet().nothrow();

export async function startKeycloak() {
  await $`${compose} up -d keycloak`.cwd(root).env(env({}));
  for (let i = 0; i < 180; i++) {
    if ((await fetch(`${ISSUER}/.well-known/openid-configuration`).catch(() => null))?.ok) break;
    await Bun.sleep(1000);
  }
  const admin = (await (await fetch(`http://localhost:${PORTS.keycloak}/realms/master/protocol/openid-connect/token`, { method: "POST", body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: "admin", password: "admin" }) })).json()) as { access_token: string };
  const headers = { Authorization: `Bearer ${admin.access_token}`, "Content-Type": "application/json" };
  const [client] = (await (await fetch(`http://localhost:${PORTS.keycloak}/admin/realms/benemetrics/clients?clientId=${CLIENT_ID}`, { headers })).json()) as Array<Record<string, unknown> & { id: string }>;
  await fetch(`http://localhost:${PORTS.keycloak}/admin/realms/benemetrics/clients/${client!.id}`, { method: "PUT", headers, body: JSON.stringify({ ...client, directAccessGrantsEnabled: true, redirectUris: ["*"] }) });
}

export async function start(extra: Record<string, string> = {}) {
  await $`${compose} up -d --no-build --scale backend=${process.env.REPLICAS ?? 1} lb consumer`.cwd(root).env(env(extra));
  for (let i = 0; i < 120; i++) {
    if ((await fetch(`http://localhost:${PORTS.backend}/livez`).catch(() => null))?.ok) return;
    await Bun.sleep(1000);
  }
  throw new Error("the stack did not become live");
}
