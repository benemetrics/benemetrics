export type CompletionTrace = {
  id: string;
  appId: string;
  issueId: string;
  attempt: number;
  source: string;
  userId: string;
};

export type TrackedCompletion = {
  trace?: CompletionTrace;
  baseUrl: string;
  model: string;
  responseModel?: string;
  system: string;
  user: string;
  output?: string;
  usage?: { input: number; output: number; reasoning: number };
  finishReason?: string;
  error?: string;
  startedMs: number;
  endedMs: number;
};

const messages = (...entries: [string, string][]) =>
  JSON.stringify(
    entries.map(([role, content]) => ({
      role,
      parts: [{ type: "text", content }],
    })),
  );

const providers: Record<string, string> = {
  "api.openai.com": "openai",
  "api.anthropic.com": "anthropic",
  "generativelanguage.googleapis.com": "gcp.gemini",
  "api.mistral.ai": "mistral_ai",
  "api.x.ai": "x_ai",
  "api.deepseek.com": "deepseek",
  "api.groq.com": "groq",
  "api.cohere.com": "cohere",
  "api.perplexity.ai": "perplexity",
};

export function trackingDsn() {
  const dsn = process.env.SENTRY_DSN_AI;
  if (!dsn) return null;
  const url = URL.parse(dsn);
  const projectId = url?.pathname.slice(1);
  if (!url || !url.username || !projectId) {
    console.error("[ai-tracking] SENTRY_DSN_AI is not a DSN");
    return null;
  }
  return { origin: url.origin, projectId, key: url.username };
}

export function trackCompletion(call: TrackedCompletion) {
  try {
    send(call);
  } catch (error) {
    console.error("[ai-tracking]", error);
  }
}

function send(call: TrackedCompletion) {
  const dsn = trackingDsn();
  if (!dsn) return;

  const host = URL.parse(call.baseUrl)?.hostname;
  const attribute = (key: string, value: string | number) => ({
    key,
    value:
      typeof value === "number"
        ? { intValue: String(value) }
        : { stringValue: value },
  });
  const attributes = [
    attribute("gen_ai.operation.name", "chat"),
    attribute("gen_ai.provider.name", host ? (providers[host] ?? host) : ""),
    attribute("gen_ai.request.model", call.model),
    attribute("benemetrics.feature", "issue-suggestion"),
    ...(call.trace
      ? [
          attribute("benemetrics.app.id", call.trace.appId),
          attribute("benemetrics.issue.id", call.trace.issueId),
          attribute("gen_ai.conversation.id", call.trace.issueId),
          attribute("benemetrics.attempt", call.trace.attempt),
          attribute("benemetrics.source", call.trace.source),
          attribute("user.id", call.trace.userId),
        ]
      : []),
    attribute("gen_ai.input.messages", messages(["system", call.system], ["user", call.user])),
    ...(call.responseModel ? [attribute("gen_ai.response.model", call.responseModel)] : []),
    ...(call.usage
      ? [
          attribute("gen_ai.usage.input_tokens", call.usage.input),
          attribute("gen_ai.usage.output_tokens", call.usage.output),
          attribute("gen_ai.usage.reasoning.output_tokens", call.usage.reasoning),
        ]
      : []),
    ...(call.output === undefined
      ? []
      : [attribute("gen_ai.output.messages", messages(["assistant", call.output]))]),
    ...(call.finishReason
      ? [
          {
            key: "gen_ai.response.finish_reasons",
            value: { arrayValue: { values: [{ stringValue: call.finishReason }] } },
          },
        ]
      : []),
    ...(call.error ? [attribute("error.type", "AiError")] : []),
  ];

  const body = {
    resourceSpans: [
      {
        resource: { attributes: [attribute("service.name", "benemetrics")] },
        scopeSpans: [
          {
            spans: [
              {
                traceId: (call.trace?.id ?? crypto.randomUUID()).replaceAll("-", ""),
                spanId: crypto.randomUUID().replaceAll("-", "").slice(0, 16),
                name: `chat ${call.model}`,
                kind: 3,
                startTimeUnixNano: String(BigInt(call.startedMs) * 1_000_000n),
                endTimeUnixNano: String(BigInt(call.endedMs) * 1_000_000n),
                attributes,
                ...(call.error && { status: { code: 2, message: call.error } }),
              },
            ],
          },
        ],
      },
    ],
  };

  fetch(
    `${dsn.origin}/api/${dsn.projectId}/otlp/v1/traces?sentry_key=${dsn.key}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    },
  ).then(
    (response) => {
      if (!response.ok) console.error(`[ai-tracking] the AI app answered ${response.status}`);
    },
    (error: unknown) => console.error("[ai-tracking]", error),
  );
}
