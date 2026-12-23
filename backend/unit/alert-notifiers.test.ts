/**
 * API Test: the alerting notifiers.
 *
 * Each notifier posts to a vendor API; the calls are captured so the
 * payload, the headers and the endpoint are asserted without a network.
 */

import {
  describe, it, expect, afterEach,
  mock,
} from "bun:test";
import { sendMsTeams } from "../alert-channels/msteams";
import { sendOpsgenie } from "../alert-channels/opsgenie";
import { sendPagerDuty } from "../alert-channels/pagerduty";
import { sendVictorOps } from "../alert-channels/victorops";
import type { AlertNotification } from "../protocol/alerting";

const realFetch = globalThis.fetch;

const notification: AlertNotification = {
  title: "Error count above the threshold",
  message: "The error count breached the rule.",
  severity: "critical",
  ruleName: "Errors",
  trigger: "threshold",
  metric: "error_count",
  value: 12,
  threshold: 5,
  issue: undefined,
  appId: null,
  occurredAt: "2026-01-01T00:00:00.000Z",
};

interface Captured {
  url: string;
  init: RequestInit;
}

function captureFetch(): Captured[] {
  const calls: Captured[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response("{}", {
      status: 202,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return calls;
}

function bodyOf(call: Captured): Record<string, unknown> {
  return JSON.parse(String(call.init.body)) as Record<string, unknown>;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("Alerting notifiers", () => {
  it("sends a PagerDuty event", async () => {
    const calls = captureFetch();
    await sendPagerDuty(notification, { routing_key: "pd-key" });

    expect(calls.length).toBe(1);
    expect(calls[0]!.url).toBe("https://events.pagerduty.com/v2/enqueue");
    const body = bodyOf(calls[0]!);
    expect(body.routing_key).toBe("pd-key");
    expect(body.event_action).toBe("trigger");
    const payload = body.payload as Record<string, unknown>;
    expect(payload.summary).toBe(notification.title);
    expect(payload.severity).toBe("critical");
    expect(payload.custom_details).toMatchObject({ metric: "error_count" });
  });

  it("sends an Opsgenie alert, responders as a list and honours the EU region", async () => {
    {
      const calls = captureFetch();
      await sendOpsgenie(notification, { api_key: "og-key" });

      expect(calls[0]!.url).toBe("https://api.opsgenie.com/v2/alerts");
      const headers = calls[0]!.init.headers as Record<string, string>;
      expect(headers.Authorization).toBe("GenieKey og-key");
      const body = bodyOf(calls[0]!);
      expect(body.message).toBe(notification.title);
      expect(body.priority).toBe("P1");
    }
    {
      mock.clearAllMocks();
      const calls = captureFetch();
      const responders = [{ name: "ops", type: "team" }];
      await sendOpsgenie(notification, {
        api_key: "og-key",
        region: "eu",
        responders,
      });

      expect(calls[0]!.url).toBe("https://api.eu.opsgenie.com/v2/alerts");
      expect(bodyOf(calls[0]!).responders).toEqual(responders);
    }
  });

  it("sends a Microsoft Teams card", async () => {
    const calls = captureFetch();
    await sendMsTeams(notification, {
      webhookUrl: "https://127.0.0.1/hook",
    });

    expect(calls[0]!.url).toBe("https://127.0.0.1/hook");
    const body = bodyOf(calls[0]!);
    expect(body).toMatchObject({
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          content: {
            type: "AdaptiveCard",
            body: [
              { type: "TextBlock", text: notification.title },
              { type: "TextBlock", text: notification.message },
            ],
          },
        },
      ],
    });
  });

  it("sends a VictorOps alert", async () => {
    const calls = captureFetch();
    await sendVictorOps(notification, {
      api_key: "vo-api",
      routing_key: "vo-route",
    });

    expect(calls[0]!.url).toBe(
      "https://alert.victorops.com/integrations/generic/20131114/alert/vo-api/vo-route",
    );
    const body = bodyOf(calls[0]!);
    expect(body.message_type).toBe("CRITICAL");
    expect(body.state_message).toBe(notification.message);
  });

  it("rejects a notifier without its credentials and reports a vendor failure", async () => {
    {
      captureFetch();
      await expect(sendPagerDuty(notification, {})).rejects.toThrow(
        "pagerduty notifier requires config.routing_key",
      );
      await expect(sendOpsgenie(notification, {})).rejects.toThrow(
        "opsgenie notifier requires config.api_key",
      );
      await expect(sendMsTeams(notification, {})).rejects.toThrow(
        "msteams notifier requires config.webhookUrl",
      );
      await expect(sendVictorOps(notification, { api_key: "a" })).rejects.toThrow(
        "victorops notifier requires config.routing_key",
      );
    }
    {
      mock.clearAllMocks();
      globalThis.fetch = (async () =>
        new Response("nope", { status: 500 })) as unknown as typeof fetch;
      await expect(
        sendPagerDuty(notification, { routing_key: "pd-key" }),
      ).rejects.toThrow("pagerduty events API responded with status 500");
    }
  });
});
