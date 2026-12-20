import { describe, expect, it } from "bun:test";
import { repoLink, repoPath } from "@/lib/repo-link";

const repo = "https://github.com/acme/shop";

describe("repoLink", () => {
  it("builds {repo}/blob/{ref}/{path}#L{from}-L{to}", () => {
    expect(repoLink(repo, "main", "src/cart.ts", 3, 9)).toBe(`${repo}/blob/main/src/cart.ts#L3-L9`);
    expect(repoLink(repo, "release/1.2", "a.ts", 1, 1)).toBe(`${repo}/blob/release/1.2/a.ts#L1-L1`);
  });

  it("cleans webpack prefixes and ./", () => {
    for (const path of ["webpack://shop/./src/cart.ts", "webpack:///./src/cart.ts", "webpack://shop/src/cart.ts", "./src/cart.ts", "/src/cart.ts"])
      expect(repoPath(path)).toBe("src/cart.ts");
  });

  it("encodes spaces and # in segments", () => {
    expect(repoLink(repo, "my#branch", "src/my file#1.ts", 1, 2)).toBe(`${repo}/blob/my%23branch/src/my%20file%231.ts#L1-L2`);
  });

  it("returns null for a .. segment and for a non-https or credentialed repo URL", () => {
    expect(repoLink(repo, "main", "../secret.ts", 1, 2)).toBeNull();
    expect(repoLink(repo, "main", "src/%2e%2e/a.ts", 1, 2)).toBe(`${repo}/blob/main/src/%252e%252e/a.ts#L1-L2`);
    expect(repoLink(repo, "../x", "a.ts", 1, 2)).toBeNull();
    for (const url of ["http://github.com/a/b", "https://u:p@github.com/a/b", "javascript:alert(1)", "https://github.com/a"])
      expect(repoLink(url, "main", "a.ts", 1, 2)).toBeNull();
    expect(repoPath("../secret.ts")).toBeNull();
  });
});
