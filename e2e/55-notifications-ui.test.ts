/**
 * E2E Test: the notification dead-letter screen in the real UI.
 *
 * Dead letters are seeded as MAX_DELIVERIES advisories; the screen lists
 * them, resends one (republished to the notify subject) and dismisses the
 * other. The API-level DLQ contract is covered by backend/tests/50.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import type { NatsConnection } from "@nats-io/transport-node";
import { jetstreamManager } from "@nats-io/jetstream";
import {
  ADMIN_HEADERS,
  ADMIN_JWT,
  primeSession,
  startTestServer,
  waitFor,
  type TestServer,
  connectNats,
} from "./test-helpers";
import { STREAMS, TOPICS } from "../backend/nats";
import { STREAM_CONSUMERS } from "../backend/stream-consumers";
import { waitForTextGone, waitForTextInUI } from "./ui-helpers";

const TITLE_DISMISS = `Dead letter ${Date.now()}`;
const TITLE_RESEND = `Resend letter ${Date.now()}`;
const CHANNEL_NAME = `dead-letter-channel-${Date.now()}`;
const ADVISORY = `$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.QUEUE.${STREAM_CONSUMERS.notifications}`;

let testServer: TestServer;
let view: Bun.WebView;
let nats: NatsConnection;
let seqDismiss = 0;
let seqResend = 0;

async function publishDeadLetter(title: string): Promise<number> {
  const manager = await jetstreamManager(nats);
  const original = await manager.jetstream().publish(
    TOPICS.NOTIFY,
    new TextEncoder().encode(
      JSON.stringify({
        notification: { title, message: "delivery failed" },
        channel: {
          id: "e2e-channel",
          name: CHANNEL_NAME,
          type: "webhook",
          config: { url: "http://127.0.0.1:1/hook" },
        },
      }),
    ),
  );
  const advisory = await manager.jetstream().publish(
    ADVISORY,
    new TextEncoder().encode(
      JSON.stringify({
        stream: STREAMS.QUEUE,
        consumer: STREAM_CONSUMERS.notifications,
        deliveries: 5,
        stream_seq: original.seq,
      }),
    ),
  );
  return advisory.seq;
}

/** Clicks `action` inside the dead-letter article showing `title`. */
async function clickArticleAction(
  title: string,
  action: string,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < 15000) {
    const clicked =
      ((await view.evaluate(`(() => {
        const article = Array.from(document.querySelectorAll("article")).find((el) => (el.innerText || "").includes(${JSON.stringify(title)}));
        const btn = Array.from(article?.querySelectorAll("button") ?? []).find((el) => (el.innerText || "").trim() === ${JSON.stringify(action)});
        if (!btn) return false;
        btn.click();
        return true;
      })()`)) as boolean) ?? false;
    if (clicked) return true;
    await Bun.sleep(300);
  }
  return false;
}

describe("Notifications UI", () => {
  beforeAll(async () => {
    nats = await connectNats();
    const manager = await jetstreamManager(nats);
    await manager.streams.purge(STREAMS.DLQ);

    seqDismiss = await publishDeadLetter(TITLE_DISMISS);
    seqResend = await publishDeadLetter(TITLE_RESEND);

    testServer = await startTestServer();
    view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
    await primeSession(view, testServer.baseUrl, ADMIN_JWT);
    await view.navigate(`${testServer.baseUrl}/notifications`);
    await waitForTextInUI(view, TITLE_DISMISS);
    await waitForTextInUI(view, TITLE_RESEND);
  }, 40000);

  afterAll(async () => {
    await nats?.close();
    await view?.close();
    testServer?.stop();
  });

  it("lists the dead letters with their channel and failure details", async () => {
    const body = await waitForTextInUI(view, TITLE_DISMISS);
    expect(body).toContain(TITLE_DISMISS);
    expect(body).toContain(TITLE_RESEND);
    expect(body).toContain(CHANNEL_NAME);
    expect(body).toContain("WEBHOOK");
    expect(body).toContain("attempts: 5");
    expect(body).toContain("max deliveries exceeded");
  }, 30000);

  it("resends the dead letter from the UI and republishes it", async () => {
    const received: string[] = [];
    const subscription = nats.subscribe(TOPICS.NOTIFY);
    const pump = (async () => {
      for await (const message of subscription) {
        received.push(new TextDecoder().decode(message.data));
      }
    })();
    await nats.flush();

    try {
      expect(await clickArticleAction(TITLE_RESEND, "Resend")).toBe(true);
      expect(await waitForTextGone(view, TITLE_RESEND)).toBe(true);
      const body = await waitForTextInUI(view, TITLE_DISMISS);
      expect(body).toContain(TITLE_DISMISS);

      await waitFor(
        async () => received.some((payload) => payload.includes(TITLE_RESEND)),
        (republished) => republished,
        25000,
      );

      const response = await fetch(
        `${testServer.baseUrl}/api/notifications/dlq?limit=100`,
        { headers: ADMIN_HEADERS },
      );
      expect(response.status).toBe(200);
      const entries = (await response.json()) as Array<{ seq: number }>;
      expect(entries.some((entry) => entry.seq === seqResend)).toBe(false);
    } finally {
      subscription.unsubscribe();
      await pump;
    }
  }, 60000);

  it("dismisses the dead letter", async () => {
    expect(await clickArticleAction(TITLE_DISMISS, "Dismiss")).toBe(true);
    expect(await waitForTextGone(view, TITLE_DISMISS)).toBe(true);

    const response = await fetch(
      `${testServer.baseUrl}/api/notifications/dlq?limit=100`,
      { headers: ADMIN_HEADERS },
    );
    expect(response.status).toBe(200);
    const entries = (await response.json()) as Array<{ seq: number }>;
    expect(entries.some((entry) => entry.seq === seqDismiss)).toBe(false);
  }, 30000);
});
