import { describe, expect, it } from "bun:test";
import { channelFields, channelTarget, channelTypes, channelVerified } from "../lib/channels";

describe("channel config mapping", () => {
  it("defines the fields of every channel type", () => {
    for (const type of channelTypes) {
      expect(channelFields[type].length).toBeGreaterThan(0);
    }
  });

  it("treats every required field as needed for verification", () => {
    expect(channelVerified("webhook", { url: "https://hooks.example.com/a" })).toBe(true);
    expect(channelVerified("webhook", {})).toBe(false);
    expect(channelVerified("webhook", { url: "   " })).toBe(false);

    expect(channelVerified("email", { host: "smtp", from: "a@b", to: "c@d" })).toBe(true);
    expect(channelVerified("email", { host: "smtp", from: "a@b" })).toBe(false);

    // Optional fields do not gate verification.
    expect(channelVerified("opsgenie", { api_key: "key" })).toBe(true);
  });

  it("treats redacted-but-configured secrets as present", () => {
    // A read model with the secret stripped still verifies.
    expect(channelVerified("slack", { channel: "#alerts" }, ["token"])).toBe(true);
    expect(channelVerified("slack", { channel: "#alerts" })).toBe(false);
    expect(channelVerified("pagerduty", {}, ["routing_key"])).toBe(true);
    expect(channelVerified("opsgenie", {}, ["api_key"])).toBe(true);
  });

  it("renders a readable target and masks secrets", () => {
    expect(channelTarget("email", { to: "oncall@example.com" })).toBe("oncall@example.com");
    expect(channelTarget("slack", { channel: "#alerts" })).toBe("#alerts");
    expect(channelTarget("slack", { channel: "alerts" })).toBe("#alerts");
    expect(channelTarget("webhook", { url: "https://hooks.example.com/a" })).toBe(
      "https://hooks.example.com/a",
    );

    const masked = channelTarget("pagerduty", {
      routing_key: "0123456789abcdef",
    });
    expect(masked).toBe("service 012345…");
    expect(masked).not.toContain("abcdef");

    expect(channelTarget("slack", {})).toBe("channel not set");

    // Redacted secrets render from the configured-keys list, never the value.
    expect(channelTarget("pagerduty", {}, ["routing_key"])).toBe("service ••••");
    expect(channelTarget("opsgenie", {}, ["api_key"])).toBe("api key ••••");
    expect(channelTarget("slack", { channel: "#a" }, ["token"])).toBe("#a");
  });
});
