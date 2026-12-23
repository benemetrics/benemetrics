import {
  afterEach, describe, expect, it,
  spyOn,
} from "bun:test";
import { toast } from "sonner";
import { copyToClipboard } from "@/lib/clipboard";

const success = spyOn(toast, "success").mockImplementation(() => "");
const error = spyOn(toast, "error").mockImplementation(() => "");

afterEach(() => {
  success.mockClear();
  error.mockClear();
});

describe("Clipboard confirmation", () => {
  it("confirms the copied item only after a successful write", async () => {
    const writeText = async () => {};
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await copyToClipboard("dsn-value", "DSN");
    expect(success).toHaveBeenCalledWith("DSN copied to clipboard");
  });

  it("does not claim a failed copy succeeded", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("Denied");
        },
      },
    });
    await copyToClipboard("dsn-value", "DSN");
    expect(success).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });
});
