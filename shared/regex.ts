import { init, RRegex } from "rregex/core";
import wasm from "rregex/lib/rregex.wasm" with { type: "file" };

await init({
  module_or_path:
    "Bun" in globalThis
      ? await Bun.file(new URL(wasm, import.meta.url)).arrayBuffer()
      : wasm,
});

export { RRegex };
