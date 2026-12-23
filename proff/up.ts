import { $ } from "bun";
import { buildBundle, uploadBundle } from "./bundle";
import { BASE_URL, PROJECT, stateFile } from "./lib";
import { seed } from "./seed";
import { down, start, startKeycloak } from "./stack";

const sha = (await $`git rev-parse --short HEAD`.text()).trim();
const release = `proff-${sha}`;

if (!(await Bun.file("proff/.image").exists()) || process.argv.includes("--build")) {
  await $`docker build -t proff-benemetrics .`;
  await Bun.write("proff/.image", sha);
}

await down();
await startKeycloak();
await start();
const self = await seed("Benemetrics self-tracking", { backend: "backend", frontend: "frontend" }, [BASE_URL]);
await start({ SENTRY_DSN: `http://${self.backend!.publicKey}@lb:8080/1`, SENTRY_DSN_FRONTEND: `http://${self.frontend!.publicKey}@localhost:31338/1` });
const sut = await seed("Proff Shop", { web: "frontend", api: "backend", ops: "service" }, ["https://shop.proff.test"]);
await buildBundle();
await uploadBundle(sut.web!.id, release);
const lbIp = (await $`docker inspect -f ${"{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}"} ${PROJECT}-lb-1`.text()).trim();
await Bun.write(stateFile("stacks"), JSON.stringify({ release, ingestUrl: `http://${lbIp}:8080`, self, sut }, null, 2));
console.log("ready", stateFile("stacks"));
