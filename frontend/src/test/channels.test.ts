import { describe, expect, it } from "bun:test";
import { alertChannelKeys, alertConnectionKeys } from "shared/alert-connections";
import {
  channelFields, channelTarget, channelTypes, channelVerified,
  connectionFields,
} from "../lib/channels";

describe("channel config mapping", () => {
  it("offers only keys the backend knows, and marks exactly its secrets", () => {
    for (const type of channelTypes) {
      const { config, secrets } = alertConnectionKeys[type];
      expect(connectionFields[type].length).toBeGreaterThan(0);
      for (const field of connectionFields[type]) {
        expect([...config, ...secrets]).toContain(field.key);
        expect(!!field.secret).toBe(secrets.includes(field.key));
      }
      for (const field of channelFields[type]) {
        expect(alertChannelKeys[type]).toContain(field.key);
        expect(field.secret).toBeUndefined();
      }
    }
  });

  it("asks an email connection for its server and a channel for its addresses", () => {
    expect(connectionFields.email.map(({ key }) => key)).toEqual(["host", "port", "user", "password"]);
    expect(channelFields.email.map(({ key }) => key)).toEqual(["from", "to"]);
    expect(channelFields.webhook).toEqual([]);
  });

  it("verifies a channel that has a connection and its required fields", () => {
    expect(channelVerified("email", { from: "a@b", to: "c@d" }, true)).toBe(true);
    expect(channelVerified("email", { from: "a@b", to: "c@d" }, false)).toBe(false);
    expect(channelVerified("email", { from: "a@b" }, true)).toBe(false);
    expect(channelVerified("webhook", {}, true)).toBe(true);
    expect(channelVerified("slack", { channel: "#alerts" }, true)).toBe(true);
  });

  it("shows the target a person recognises", () => {
    expect(channelTarget("email", { to: "oncall@example.com" })).toBe("oncall@example.com");
    expect(channelTarget("email", {})).toBe("recipient not set");
    expect(channelTarget("slack", { channel: "#alerts" })).toBe("#alerts");
    expect(channelTarget("slack", { channel: "alerts" })).toBe("#alerts");
    expect(channelTarget("slack", {})).toBe("channel not set");
    expect(channelTarget("webhook", {}, "Hooks")).toBe("Hooks");
    expect(channelTarget("webhook", {})).toBe("no connection");
    expect(channelTarget("opsgenie", { priority: "P2" }, "Genie")).toBe("Genie · P2");
    expect(channelTarget("opsgenie", {}, "Genie")).toBe("Genie");
  });
});
