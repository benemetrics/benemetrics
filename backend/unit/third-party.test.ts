import { describe, expect, it } from "bun:test";
import { thirdPartyPackage } from "../domain/third-party";

describe("thirdPartyPackage", () => {
  it("names the package from the last node_modules segment", () => {
    expect(thirdPartyPackage("webpack://app/./node_modules/a/node_modules/lodash/fp.js", { lodash: "4.17.21" })).toEqual({
      name: "lodash",
      version: "4.17.21",
    });
  });

  it("handles @scope/name", () => {
    expect(thirdPartyPackage("/srv/node_modules/@sentry/node/index.js", { "@sentry/node": "8.0.0" })).toEqual({
      name: "@sentry/node",
      version: "8.0.0",
    });
  });

  it("reads the version from modules by name, then from a .pnpm/name@version segment, else null", () => {
    const pnpm = "/srv/node_modules/.pnpm/zod@3.23.8_peer@1/node_modules/zod/index.js";
    expect(thirdPartyPackage(pnpm, { zod: "9.9.9" })?.version).toBe("9.9.9");
    expect(thirdPartyPackage(pnpm, undefined)).toEqual({ name: "zod", version: "3.23.8" });
    expect(thirdPartyPackage("/srv/node_modules/@a/b/x.js", {})).toEqual({ name: "@a/b", version: null });
    expect(thirdPartyPackage("/srv/node_modules/.pnpm/@a+b@2.0.0/node_modules/@a/b/x.js", undefined)).toEqual({
      name: "@a/b",
      version: "2.0.0",
    });
  });

  it("does not read inherited properties of modules", () => {
    expect(thirdPartyPackage("/srv/node_modules/constructor/x.js", {})).toEqual({ name: "constructor", version: null });
  });

  it("is undefined without a node_modules segment or a package after it", () => {
    expect(thirdPartyPackage("src/app.ts", {})).toBeUndefined();
    expect(thirdPartyPackage("/srv/node_modules", {})).toBeUndefined();
    expect(thirdPartyPackage("/srv/node_modules/.bin/x", {})).toBeUndefined();
    expect(thirdPartyPackage("/srv/node_modules/@scope", {})).toBeUndefined();
  });
});
