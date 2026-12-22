import { describe, expect, it, mock } from "bun:test";
import {
  alertChannelKeys,
  alertConnectionKeys,
  channelComplete,
  connectionComplete,
} from "shared/alert-connections";

describe("alert connection fields", () => {
  it("splits each type's keys between its connection and its channel", () => {
    expect(alertConnectionKeys).toEqual({
      email: { config: ["host", "port", "user"], secrets: ["password"] },
      slack: { config: [], secrets: ["token", "webhookUrl"] },
      pagerduty: { config: [], secrets: ["routing_key"] },
      webhook: { config: [], secrets: ["url", "secret", "headers"] },
      rocketchat: { config: [], secrets: ["webhookUrl"] },
      opsgenie: { config: ["region"], secrets: ["api_key"] },
      msteams: { config: [], secrets: ["webhookUrl"] },
      victorops: { config: [], secrets: ["api_key", "routing_key"] },
    });
    expect(alertChannelKeys).toEqual({
      email: ["from", "to"],
      slack: ["channel"],
      pagerduty: ["severity", "custom_details"],
      webhook: [],
      rocketchat: [],
      opsgenie: ["priority", "responders", "tags"],
      msteams: [],
      victorops: ["message_type", "entity_display_name"],
    });
  });

  it("completes a connection or a channel with its required keys", () => {
    {
      expect(connectionComplete("slack", { webhookUrl: "https://h" })).toBe(true);
      expect(connectionComplete("slack", { token: "x" })).toBe(true);
      expect(connectionComplete("slack", {})).toBe(false);
      expect(connectionComplete("victorops", { api_key: "k" })).toBe(false);
      expect(connectionComplete("victorops", { api_key: "k", routing_key: "r" })).toBe(true);
      expect(connectionComplete("email", { host: "  " })).toBe(false);
      expect(connectionComplete("email", { host: "smtp" })).toBe(true);
      expect(connectionComplete("webhook", { url: "https://h" })).toBe(true);
    }
    {
      mock.clearAllMocks();
      expect(channelComplete("email", { from: "a@b", to: "c@d" })).toBe(true);
      expect(channelComplete("email", { from: "a@b" })).toBe(false);
      expect(channelComplete("webhook", {})).toBe(true);
    }
  });
});
