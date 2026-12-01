// User-written log patterns run on every ingested line of every tenant, so
// they never reach JS RegExp (backtracking: a pattern like `(b+)+$` takes
// exponential time). They run on Rust's `regex` crate compiled to WASM, which
// matches in linear time. The browser preview uses the same engine, so the
// patterns it accepts are exactly the ones ingest accepts.
import { init, RRegex } from "rregex/core";
import wasm from "rregex/lib/rregex.wasm" with { type: "file" };

// Bun gets the asset's path (relative to the bundle once built), the browser
// bundle its URL.
await init({
  module_or_path:
    "Bun" in globalThis
      ? await Bun.file(new URL(wasm, import.meta.url)).arrayBuffer()
      : wasm,
});

export { RRegex };
