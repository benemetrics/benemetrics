import { buildBundle, uploadBundle } from "./bundle";
import { stateFile } from "./lib";
import { seed } from "./seed";

const release = `proff-${process.env.RELEASE ?? "remote"}`;
const sut = await seed("Proff Shop", { web: "frontend", api: "backend", ops: "service" }, ["https://shop.proff.test"]);
await buildBundle();
await uploadBundle(sut.web!.id, release);
await Bun.write(stateFile("stacks"), JSON.stringify({ release, ingestUrl: process.env.PROFF_BASE_URL, self: {}, sut }, null, 2));
console.log("ready", stateFile("stacks"));
