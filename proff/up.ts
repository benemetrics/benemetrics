import { $ } from "bun";
import { buildBundle, uploadBundle } from "./bundle";
import { HOST, STACKS, STATE, stateFile } from "./lib";
import { seed } from "./seed";
import { up } from "./stack";

const sha = (await $`git rev-parse --short HEAD`.text()).trim();
const RELEASE = `proff-${sha}`;

if (!(await fetch(`http://${HOST}:9099/jwks`).catch(() => null))?.ok) {
  Bun.spawn(["bun", `${import.meta.dir}/oidc-stub.ts`], { stdout: Bun.file(`${STATE}/oidc.log`), stderr: Bun.file(`${STATE}/oidc.log`), stdin: "ignore" }).unref();
  await Bun.sleep(1500);
}

if (!(await Bun.file("proff/.image").exists()) || process.argv.includes("--build")) {
  await $`docker build -t proff-benemetrics .`;
  await Bun.write("proff/.image", sha);
}

await up("monitor");
const monitor = await seed("monitor", "Benemetrics self-tracking", { backend: "backend", frontend: "frontend" }, [`http://localhost:${STACKS.sut.backend}`]);
await up("sut", {
  SENTRY_DSN: `http://${monitor.backend!.publicKey}@${HOST}:${STACKS.monitor.backend}/1`,
  SENTRY_DSN_FRONTEND: `http://${monitor.frontend!.publicKey}@localhost:${STACKS.monitor.backend}/1`,
});
const sut = await seed("sut", "Proff Shop", { web: "frontend", api: "backend", ops: "service" }, ["https://shop.proff.test"]);
await buildBundle();
await uploadBundle(sut.web!.id, RELEASE);
await Bun.write(stateFile("stacks"), JSON.stringify({ release: RELEASE, monitor, sut }, null, 2));
console.log("ready", stateFile("stacks"));
