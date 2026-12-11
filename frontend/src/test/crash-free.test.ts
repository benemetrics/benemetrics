import { expect, it } from "bun:test";
import { crashFree } from "@/lib/data";

it("floors the crash-free share without float error", () => {
  // 1 - 4/5 is 0.19999999999999996 in floating point.
  expect(crashFree(5, 4)).toBe("20%");
  expect(crashFree(10, 9)).toBe("10%");
  expect(crashFree(3, 1)).toBe("66.66%");
  expect(crashFree(0, 0)).toBe("—");
});
