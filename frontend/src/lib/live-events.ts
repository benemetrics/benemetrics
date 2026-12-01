import authEnv from "./auth-env";
import type { StoredEventRecord } from "./event-view";

export interface LiveIssueDigest {
  eventId: string;
  fingerprint: string;
  title: string;
  culprit: string | null;
  level: string;
  type: "error" | "message";
  release: string | null;
  environment: string | null;
  user: string | null;
  tags: Record<string, string>;
}

export interface LiveTrackedIssue {
  id: string;
  fingerprint: string;
  title: string;
}

export interface LiveEventItem {
  id: string;
  projectId: string;
  appId?: string;
  itemTypes: string[];
  event: Record<string, unknown> | null;
  transaction: Record<string, unknown> | null;
  feedback: Record<string, unknown> | null;
  receivedAt: string;
  issueEvents: LiveIssueDigest[];
}

export interface LiveIssueUpdate {
  issues: LiveTrackedIssue[];
  receivedAt?: string;
}

export type LiveFeedStatus = "connecting" | "connected" | "closed" | "error";

type LiveMessage = Record<string, unknown> & {
  envelopeHeader: string;
  envelopeItems: string;
};

export function parseLiveMessages(payload: string): LiveMessage[] {
  const parsed: LiveMessage[] = [];
  for (const line of payload.split("\n")) {
    if (!line.trim()) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      if (
        typeof record["envelopeHeader"] !== "string" ||
        typeof record["envelopeItems"] !== "string"
      )
        continue;
      parsed.push(record as LiveMessage);
    } catch {
    }
  }
  return parsed;
}

function toItem(message: LiveMessage): LiveEventItem | null {
  let items: Array<{ header?: { type?: string }; payload?: unknown }> = [];
  try {
    const parsed: unknown = JSON.parse(message.envelopeItems);
    if (!Array.isArray(parsed)) return null;
    items = parsed as never;
  } catch {
    return null;
  }
  const type = (item: { header?: { type?: string } }) => item.header?.type ?? "";
  const pick = (name: string) => items.find((item) => type(item) === name)?.payload;
  const event = pick("event");
  const transaction = pick("transaction") ?? pick("span");
  const feedback = pick("feedback") ?? pick("user_feedback");
  let issueEvents: LiveIssueDigest[] = [];
  if (typeof message["issueEvents"] === "string")
    try {
      const parsed: unknown = JSON.parse(message["issueEvents"]);
      if (Array.isArray(parsed)) issueEvents = parsed as LiveIssueDigest[];
    } catch {}
  return {
    id: typeof message["id"] === "string" ? message["id"] : "",
    projectId: typeof message["projectId"] === "string" ? message["projectId"] : "",
    ...(typeof message["appId"] === "string" ? { appId: message["appId"] } : {}),
    itemTypes: items.map(type),
    event: event && typeof event === "object" ? (event as Record<string, unknown>) : null,
    transaction:
      transaction && typeof transaction === "object"
        ? (transaction as Record<string, unknown>)
        : null,
    feedback:
      feedback && typeof feedback === "object" ? (feedback as Record<string, unknown>) : null,
    receivedAt:
      typeof message["receivedAt"] === "string" ? message["receivedAt"] : new Date().toISOString(),
    issueEvents,
  };
}

export function parseIssueUpdates(payload: string): LiveIssueUpdate | null {
  try {
    const value: unknown = JSON.parse(payload);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (!Array.isArray(record["issues"])) return null;
    return {
      issues: record["issues"] as LiveTrackedIssue[],
      ...(typeof record["receivedAt"] === "string" ? { receivedAt: record["receivedAt"] } : {}),
    };
  } catch {
    return null;
  }
}

export function toStoredEvent(item: LiveEventItem): StoredEventRecord {
  return {
    id: item.id,
    receivedAt: item.receivedAt,
    itemTypes: item.itemTypes,
    event: item.event,
    transaction: item.transaction,
    feedback: item.feedback,
  };
}

let nextSubscriptionId = 1;

interface SubjectOptions {
  url?: string;
  authToken?: string;
  getAuthToken?: () => string | null;
}

export function subscribeSubject(
  subject: string,
  handlers: {
    onMessage: (payload: string) => void;
    onStatus?: (status: LiveFeedStatus) => void;
  },
  options: SubjectOptions = {},
): () => void {
  const url =
    options.url ??
    (authEnv["NATS_WS_URL"] ||
      `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.hostname}:9222`);
  const sid = String(nextSubscriptionId++);
  let ws: WebSocket | null = null;
  let buffer = "";
  let closed = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const onFrame = (data: string) => {
    buffer += data;
    for (;;) {
      const lineEnd = buffer.indexOf("\r\n");
      if (lineEnd < 0) return;
      const line = buffer.slice(0, lineEnd);
      const op = line.split(" ")[0];
      if (op === "MSG") {
        const count = Number(line.split(" ").at(-1));
        const payloadStart = lineEnd + 2;
        if (!Number.isFinite(count) || buffer.length < payloadStart + count) return;
        handlers.onMessage(buffer.slice(payloadStart, payloadStart + count));
        buffer = buffer.slice(payloadStart + count + 2);
      } else if (op === "PING") {
        ws?.send("PONG\r\n");
        buffer = buffer.slice(lineEnd + 2);
      } else {
        buffer = buffer.slice(lineEnd + 2);
      }
    }
  };

  const scheduleReconnect = () => {
    if (closed) return;
    attempt += 1;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5));
    retryTimer = setTimeout(connect, delay);
  };

  const connect = () => {
    if (closed) return;
    handlers.onStatus?.("connecting");
    try {
      ws = new WebSocket(url);
    } catch {
      handlers.onStatus?.("error");
      scheduleReconnect();
      return;
    }
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      attempt = 0;
      const authToken = options.authToken ?? options.getAuthToken?.() ?? undefined;
      ws?.send(
        `CONNECT ${JSON.stringify({
          verbose: false,
          pedantic: false,
          tls_required: false,
          name: "benemetrics-ui",
          lang: "js",
          version: "1.0.0",
          protocol: 1,
          ...(authToken ? { auth_token: authToken } : {}),
        })}\r\n`,
      );
      ws?.send(`SUB ${subject} ${sid}\r\n`);
      handlers.onStatus?.("connected");
    };
    ws.onmessage = (event) => {
      const data: unknown = event.data;
      if (typeof data === "string") onFrame(data);
      else if (data instanceof ArrayBuffer) onFrame(new TextDecoder().decode(data));
      else if (typeof Blob !== "undefined" && data instanceof Blob) void data.text().then(onFrame);
    };
    ws.onerror = () => {
      if (!closed) handlers.onStatus?.("error");
    };
    ws.onclose = () => {
      if (closed) return;
      handlers.onStatus?.("closed");
      scheduleReconnect();
    };
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    handlers.onStatus?.("closed");
    try {
      ws?.close();
    } catch {
    }
  };
}

export function subscribeLiveFeed(
  handlers: {
    onItem?: (item: LiveEventItem) => void;
    onEvent?: (item: LiveEventItem) => void;
    onIssues?: (update: LiveIssueUpdate) => void;
    onStatus?: (status: LiveFeedStatus) => void;
    projectId?: string;
    appId?: string;
  },
  options: SubjectOptions & { projectId?: string; appId?: string } = {},
): () => void {
  const projectId = options.projectId ?? handlers.projectId;
  const appId = options.appId ?? handlers.appId;
  if (!projectId || !appId) return () => {};
  const scope = `${projectId}.${appId}`;
  const subjectOptions: SubjectOptions = {
    ...(options.url !== undefined ? { url: options.url } : {}),
    ...(options.authToken !== undefined ? { authToken: options.authToken } : {}),
    ...(options.getAuthToken !== undefined ? { getAuthToken: options.getAuthToken } : {}),
  };
  const closeEvents = subscribeSubject(
    `benemetrics.events.${scope}`,
    {
      onMessage: (payload) => {
        for (const message of parseLiveMessages(payload)) {
          const item = toItem(message);
          if (!item) continue;
          handlers.onEvent?.(item);
          handlers.onItem?.(item);
        }
      },
      ...(handlers.onStatus ? { onStatus: handlers.onStatus } : {}),
    },
    subjectOptions,
  );

  const closeIssues = subscribeSubject(
    `benemetrics.issues.${scope}`,
    {
      onMessage: (payload) => {
        const update = parseIssueUpdates(payload);
        if (update) handlers.onIssues?.(update);
      },
    },
    subjectOptions,
  );

  return () => {
    closeEvents();
    closeIssues();
  };
}
