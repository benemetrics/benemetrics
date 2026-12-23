import { mkdirSync } from "node:fs";

export const STATE = `${import.meta.dir}/.state`;
export const HOST = process.env.PROFF_HOST ?? "172.17.0.1";
export const PROJECT = "proff";
export const PORTS = { backend: 31338, postgres: 5442, valkey: 6389, clickhouse: 8133, natsMonitor: 8232, keycloak: 18080 };
export const ISSUER = `http://${HOST}:${PORTS.keycloak}/realms/benemetrics`;
export const CLIENT_ID = "benemetrics";
export const BASE_URL = process.env.PROFF_BASE_URL ?? `http://localhost:${PORTS.backend}`;

mkdirSync(STATE, { recursive: true });

const form = (body: Record<string, string>) => ({ method: "POST", body: new URLSearchParams(body) });

let cached: { token: string; expiresAt: number } | undefined;

export async function adminToken() {
  if (cached && cached.expiresAt > Date.now() + 30000) return cached.token;
  const response = await fetch(`${ISSUER}/protocol/openid-connect/token`, form({ grant_type: "password", client_id: CLIENT_ID, username: "sso@example.com", password: "sentry", scope: "openid groups" }));
  if (!response.ok) throw new Error(`keycloak login failed: ${response.status} ${(await response.text()).slice(0, 200)}`);
  const body = (await response.json()) as { id_token: string; expires_in: number };
  cached = { token: body.id_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return cached.token;
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${BASE_URL}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await adminToken()}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${(await response.text()).slice(0, 300)}`);
  return (response.headers.get("content-type")?.includes("json") ? response.json() : undefined) as T;
}

export const stateFile = (name: string) => `${STATE}/${name}.json`;
export const readState = <T>(name: string) => Bun.file(stateFile(name)).json() as Promise<T>;

export async function clickhouse<T = Record<string, unknown>>(query: string): Promise<T[]> {
  const response = await fetch(`${process.env.PROFF_CLICKHOUSE ?? `http://localhost:${PORTS.clickhouse}`}/?default_format=JSON`, { method: "POST", body: query });
  if (!response.ok) throw new Error(`clickhouse ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return ((await response.json()) as { data: T[] }).data;
}
