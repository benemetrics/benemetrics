/**
 * Request and error coverage for the chat, webhook and email notifiers and
 * their helpers.
 */
import { describe, it, expect, afterEach, mock, spyOn } from "bun:test";
import nodemailer from "nodemailer";
import { sendEmail } from "../alert-channels/email";
import { sendSlack } from "../alert-channels/slack";
import { sendRocketChat } from "../alert-channels/rocketchat";
import { sendWebhook } from "../alert-channels/webhook";
import { buildChannelTestNotification } from "../domain/alerting/notifications";
import { createHmac } from "node:crypto";
import {
  formatChatText,
  optionalRecord,
  optionalString,
  optionalStringList,
  requireString,
} from "../alert-channels/helpers";
import type { AlertNotification } from "../protocol/alerting";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// Bun's fetch carries a `preconnect` helper the bare mocks below don't
// implement; the cast keeps the hermetic mocks assignable.
function mockFetch(impl: (...args: any[]) => Promise<Response>): void {
  globalThis.fetch = impl as unknown as typeof fetch;
}

const notification: AlertNotification = {
  title: "Errors",
  message: "Too many",
  severity: "critical",
  ruleName: "Errors",
  trigger: "threshold",
  metric: "error_count",
  value: 10,
  threshold: 5,
  appId: null,
  occurredAt: "2026-01-01T00:00:00.000Z",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("notification helpers", () => {
  it("reads optional config values and formats chat text", () => {
    expect(requireString({ a: "x" }, "a", "webhook")).toBe("x");
    expect(() => requireString({}, "a", "webhook")).toThrow(
      "requires config.a",
    );
    expect(optionalString({ a: "x" }, "a")).toBe("x");
    expect(optionalString({ a: "" }, "a")).toBeUndefined();
    expect(optionalRecord({ a: { b: 1 } }, "a")).toEqual({ b: 1 });
    expect(optionalRecord({ a: [] }, "a")).toBeUndefined();
    expect(optionalStringList({ a: [1, "", "x"] }, "a")).toEqual(["1", "x"]);
    expect(optionalStringList({ a: "x" }, "a")).toBeUndefined();
    expect(formatChatText(notification)).toContain(":rotating_light:");
    expect(formatChatText(notification)).toContain("metric: error_count");
    expect(
      formatChatText({
        ...notification,
        trigger: "new_issue",
        metric: null,
        issue: { fingerprint: "fp", title: "Boom" },
      }),
    ).toContain("issue: fp");
    // A channel test carries neither a metric nor an issue.
    const test = formatChatText(buildChannelTestNotification("Hook"));
    expect(test).toContain(":information_source:");
    expect(test).not.toContain("metric:");
  });
});

describe("slack notifier", () => {
  it("posts to a Slack webhook URL or chat.postMessage, rejecting a non-ok response or body", async () => {
    {
      const calls: Array<{ url: string; body: unknown }> = [];
      mockFetch(async (url, init) => {
        calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
        return jsonResponse({});
      });
      await sendSlack(notification, { webhookUrl: "http://127.0.0.1/" });
      expect(calls).toEqual([
        {
          url: "http://127.0.0.1/",
          body: { text: formatChatText(notification) },
        },
      ]);

      mockFetch(async () => jsonResponse({}, 500));
      await expect(
        sendSlack(notification, { webhookUrl: "http://127.0.0.1/" }),
      ).rejects.toThrow("status 500");
    }
    {
      mock.clearAllMocks();
      let request: { url: string; init?: RequestInit } | undefined;
      mockFetch(async (url, init) => {
        request = { url: String(url), init };
        return jsonResponse({ ok: true });
      });
      await sendSlack(notification, {
        token: "t",
        channel: "c",
      });
      expect(request!.url).toBe("https://slack.com/api/chat.postMessage");
      expect(
        (request!.init?.headers as Record<string, string>).Authorization,
      ).toBe("Bearer t");
      expect(JSON.parse(String(request!.init?.body))).toEqual({
        channel: "c",
        text: formatChatText(notification),
      });

      mockFetch(async () => jsonResponse({ ok: false }));
      await expect(
        sendSlack(notification, { token: "t", channel: "c" }),
      ).rejects.toThrow("chat.postMessage failed");
      await expect(sendSlack(notification, {})).rejects.toThrow(
        "requires config.token",
      );
    }
  });
});

describe("rocket.chat notifier", () => {
  it("posts the threshold and issue shapes", async () => {
    let body: unknown;
    mockFetch(async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return jsonResponse({});
    });
    await sendRocketChat(notification, {
      webhookUrl: "http://127.0.0.1/",
    });
    expect(body).toMatchObject({
      attachments: [{ fields: [{ title: "Metric" }, { title: "Threshold" }] }],
    });

    await sendRocketChat(
      {
        ...notification,
        trigger: "new_issue",
        metric: null,
        issue: { fingerprint: "fp", title: "Boom" },
      },
      { webhookUrl: "http://127.0.0.1/" },
    );
    expect(body).toMatchObject({
      attachments: [{ fields: [{ title: "Issue" }, { title: "Trigger" }] }],
    });

    mockFetch(async () => jsonResponse({}, 503));
    await expect(
      sendRocketChat(notification, { webhookUrl: "http://127.0.0.1/" }),
    ).rejects.toThrow("status 503");
    await expect(sendRocketChat(notification, {})).rejects.toThrow(
      "requires config.webhookUrl",
    );
  });
});

describe("webhook notifier", () => {
  it("posts a webhook with custom headers and a signature, and reports connection and status failures", async () => {
    {
      let init: RequestInit | undefined;
      mockFetch(async (_url, request) => {
        init = request;
        return jsonResponse({});
      });
      await sendWebhook(notification, {
        url: "http://127.0.0.1/",
        headers: { "X-Test": "1", ignored: 2 },
        secret: "s3cret",
      });
      const headers = init?.headers as Record<string, string>;
      expect(headers["X-Test"]).toBe("1");
      // A non-string header value is dropped, not stringified.
      expect(headers).not.toHaveProperty("ignored");
      // Sentry's scheme: HMAC-SHA256 over `<timestamp>.<body>`.
      const timestamp = headers["X-Sentry-Hook-Timestamp"]!;
      expect(headers["X-Sentry-Hook-Signature"]).toBe(
        `t=${timestamp},v1=${createHmac("sha256", "s3cret")
          .update(`${timestamp}.${init?.body}`)
          .digest("hex")}`,
      );
    }
    {
      mock.clearAllMocks();
      mockFetch(async () => {
        throw new Error("connection failed for https://example.test/private-token");
      });
      try {
        await sendWebhook(notification, { url: "http://127.0.0.1/" });
        throw new Error("expected delivery failure");
      } catch (error) {
        expect((error as Error).message).toContain("webhook 127.0.0.1 failed to connect");
        expect((error as Error).message).not.toContain("private-token");
      }

      mockFetch(async () => jsonResponse({}, 400));
      await expect(
        sendWebhook(notification, { url: "http://127.0.0.1/" }),
      ).rejects.toThrow("status 400");
      await expect(sendWebhook(notification, {})).rejects.toThrow(
        "requires config.url",
      );
    }
  });
});

describe("email notifier", () => {
  it("sends one mail with the parsed recipients and the alert details, requiring a host, sender and recipient and refusing a disallowed host", async () => {
    {
      const sendMail = mock(async (_message: Record<string, unknown>) => ({}));
      const createTransport = spyOn(
        nodemailer,
        "createTransport",
      ).mockReturnValue({
        sendMail,
      } as never);
      try {
        await sendEmail(notification, {
          host: "127.0.0.1",
          port: 465,
          from: "alerts@example.test",
          to: "a@example.test, b@example.test,",
          user: "u",
          password: "p",
        });
        expect(createTransport.mock.calls[0]![0]).toMatchObject({
          host: "127.0.0.1",
          port: 465,
          secure: true,
          auth: { user: "u", pass: "p" },
        });
        const message = sendMail.mock.calls[0]![0];
        expect(message).toMatchObject({
          from: "alerts@example.test",
          to: ["a@example.test", "b@example.test"],
          subject: notification.title,
        });
        expect(String(message.text)).toContain("severity: critical");
        expect(String(message.text)).toContain("rule: Errors");

        // STARTTLS on the default port, and no auth without a password.
        await sendEmail(notification, {
          host: "127.0.0.1",
          from: "alerts@example.test",
          to: "a@example.test",
          user: "u",
        });
        const second = createTransport.mock.calls[1]![0] as Record<
          string,
          unknown
        >;
        expect(second).toMatchObject({ port: 587, secure: false });
        expect(second).not.toHaveProperty("auth");
      } finally {
        createTransport.mockRestore();
      }
    }
    {
      mock.clearAllMocks();
      for (const missing of ["host", "from", "to"]) {
        const config: Record<string, unknown> = {
          host: "127.0.0.1",
          from: "alerts@example.test",
          to: "a@example.test",
        };
        delete config[missing];
        await expect(sendEmail(notification, config)).rejects.toThrow(
          `requires config.${missing}`,
        );
      }
      await expect(
        sendEmail(notification, {
          host: "169.254.169.254",
          from: "alerts@example.test",
          to: "a@example.test",
        }),
      ).rejects.toThrow("egress denied");
    }
  });
});
