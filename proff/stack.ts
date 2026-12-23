import { $ } from "bun";
import { CLIENT_ID, ISSUER, STACKS, type StackName, baseUrl } from "./lib";

const root = `${import.meta.dir}/..`;

function compose(stack: StackName) {
  const s = STACKS[stack];
  const files = ["docker-compose.yml", ...(stack === "sut" ? ["docker-compose.stress.yml"] : []), "proff/compose.yml"].flatMap((f) => ["-f", f]);
  return ["docker", "compose", "-p", s.project, ...files];
}

export function env(stack: StackName, extra: Record<string, string> = {}) {
  const s = STACKS[stack];
  return {
    ...process.env,
    PORT_POSTGRES: String(s.postgres),
    PORT_VALKEY: String(s.valkey),
    PORT_CLICKHOUSE: String(s.clickhouse),
    PORT_NATS_MONITOR: String(s.natsMonitor),
    PORT_BACKEND: String(s.backend),
    OIDC_ISSUER: ISSUER,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_ALLOW_INSECURE_HTTP: "true",
    SECRETS_ENCRYPTION_KEY: "ZGV2LW9ubHktc2VjcmV0cy1lbmNyeXB0aW9uLWtleSE=",
    ...extra,
  };
}

export async function down(stack: StackName) {
  await $`${compose(stack)} down -v --remove-orphans`.cwd(root).env(env(stack)).quiet().nothrow();
}

export async function up(stack: StackName, extra: Record<string, string> = {}) {
  await down(stack);
  await $`${compose(stack)} up -d --no-build consumer`.cwd(root).env(env(stack, extra));
  for (let i = 0; i < 120; i++) {
    if ((await fetch(`${baseUrl(stack)}/livez`).catch(() => null))?.ok) return;
    await Bun.sleep(1000);
  }
  throw new Error(`${stack} did not become live`);
}
