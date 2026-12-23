import * as jose from "jose";
import { existsSync, mkdirSync } from "node:fs";

export const STATE = `${import.meta.dir}/.state`;
export const HOST = "172.17.0.1";
export const OIDC_PORT = 9099;
export const ISSUER = `http://${HOST}:${OIDC_PORT}`;
export const CLIENT_ID = "proff";
export const STACKS = {
  monitor: { project: "proff-monitor", backend: 31339, postgres: 5452, valkey: 6399, clickhouse: 8143, natsMonitor: 8242 },
  sut: { project: "proff-sut", backend: 31338, postgres: 5442, valkey: 6389, clickhouse: 8133, natsMonitor: 8232 },
} as const;
export type StackName = keyof typeof STACKS;

mkdirSync(STATE, { recursive: true });

export async function signingKey() {
  const path = `${STATE}/jwk.json`;
  if (!existsSync(path)) {
    const pair = await jose.generateKeyPair("RS256", { extractable: true });
    await Bun.write(path, JSON.stringify({ private: await jose.exportJWK(pair.privateKey), public: await jose.exportJWK(pair.publicKey) }));
  }
  const { private: priv, public: pub } = await Bun.file(path).json();
  return { privateKey: (await jose.importJWK(priv, "RS256")) as CryptoKey, publicJwk: { ...pub, kid: "proff", alg: "RS256", use: "sig" } };
}

export async function adminToken(expiresIn = "8h") {
  const { privateKey } = await signingKey();
  return new jose.SignJWT({ email: "proff@example.com", name: "Proff", groups: ["admin"] })
    .setProtectedHeader({ alg: "RS256", kid: "proff" })
    .setSubject("proff-admin")
    .setIssuer(ISSUER)
    .setAudience(CLIENT_ID)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(privateKey);
}

export const baseUrl = (stack: StackName) => `http://localhost:${STACKS[stack].backend}`;

export async function api<T = unknown>(stack: StackName, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${baseUrl(stack)}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await adminToken()}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${(await response.text()).slice(0, 300)}`);
  return (response.headers.get("content-type")?.includes("json") ? response.json() : undefined) as T;
}

export const stateFile = (name: string) => `${STATE}/${name}.json`;
export const readState = <T>(name: string) => Bun.file(stateFile(name)).json() as Promise<T>;

export async function clickhouse<T = Record<string, unknown>>(stack: StackName, query: string): Promise<T[]> {
  const response = await fetch(`http://localhost:${STACKS[stack].clickhouse}/?default_format=JSON`, { method: "POST", body: query });
  if (!response.ok) throw new Error(`clickhouse ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return ((await response.json()) as { data: T[] }).data;
}
