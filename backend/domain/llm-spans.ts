import { createHash } from "node:crypto";
import type { AiConfig } from "shared/apps";
import { RRegex } from "shared/regex";
import type { LlmCallRow } from "clickhouse/schema/llm-calls";
import type { ModelPrice } from "../models-dev";
import type { SentryEvent } from "../protocol/sentry";
import type {
  OtlpExportTraceServiceRequest,
  OtlpKeyValue,
  OtlpSpan,
} from "../protocol/otlp";
import { nanoToSeconds, unwrapValue } from "./otlp-convert";

export type LlmCall = Omit<LlmCallRow, "projectId" | "appId" | "receivedAt">;

type Attributes = Record<string, unknown>;

const attributesOf = (list: OtlpKeyValue[] | undefined) => {
  const out: Attributes = {};
  for (const { key, value } of list ?? [])
    if (key) out[key] = unwrapValue(value);
  return out;
};

const text = (value: unknown) =>
  value === undefined || value === null
    ? ""
    : typeof value === "string"
      ? value
      : JSON.stringify(value);

const first = (attributes: Attributes, ...names: string[]) =>
  names.map((name) => attributes[name]).find((value) => value !== undefined);

const short = (value: unknown) => text(value).slice(0, 200);

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(Math.floor(value), 1e12)
    : 0;

const isContent = (key: string) =>
  /^gen_ai\.(input\.messages|output\.messages|system_instructions|tool\.(call\.(arguments|result)|definitions)|(prompt|completion)(\..*)?)$/.test(
    key,
  );

const isKnown = (key: string) =>
  ["user.id", "enduser.id", "session.id", "error.type"].includes(key) ||
  /^(gen_ai|benemetrics|feature_flag|exception|sentry\.measurement)\./.test(key);

export const withoutLlmContent = (
  request: OtlpExportTraceServiceRequest,
  contentMode: AiConfig["contentMode"],
) => {
  const isKept = ({ key = "" }: OtlpKeyValue) =>
    !isContent(key) && (contentMode !== "off" || isKnown(key));
  return {
    resourceSpans: (request.resourceSpans ?? []).map((resourceSpans) => ({
      ...resourceSpans,
      scopeSpans: (resourceSpans.scopeSpans ?? []).map((scope) => ({
        ...scope,
        spans: (scope.spans ?? []).map((span) => ({
          ...span,
          attributes: (span.attributes ?? []).filter(isKept),
          events: (span.events ?? []).map((event) => ({
            ...event,
            attributes: (event.attributes ?? []).filter(isKept),
          })),
        })),
      })),
    })),
  };
};

export function llmMetricSamples(
  calls: LlmCall[],
  context: { projectId: string; appId: string; receivedAt: string },
) {
  return calls
    .filter((call) => call.kind === "generation")
    .flatMap((call) =>
      [
        ["llm_cost", call.costUsd],
        ["llm_tokens", call.inputTokens + call.outputTokens],
        ["llm_latency", call.latencyMs],
      ].flatMap(([metric, value]) =>
        value === null
          ? []
          : [
              {
                ...context,
                receivedAt: call.startedAt,
                eventId: call.spanId,
                metric: metric as string,
                value: value as number,
                dimension: call.model,
                tags: {},
              },
            ],
      ),
    );
}

export function mapLlmCalls(
  request: OtlpExportTraceServiceRequest,
  config: AiConfig,
  priceOf: (
    provider: string,
    model: string,
  ) => ModelPrice | undefined,
): LlmCall[] {
  const redactions =
    config.contentMode === "redacted"
      ? config.redactions.flatMap((pattern) => {
          try {
            return [new RRegex(pattern)];
          } catch {
            return [];
          }
        })
      : [];
  try {
    const rows: LlmCall[] = [];
    for (const resourceSpans of request.resourceSpans ?? []) {
      const resource = attributesOf(resourceSpans.resource?.attributes);
      const spans = (resourceSpans.scopeSpans ?? []).flatMap(
        (scope) => scope.spans ?? [],
      );
      const byId = new Map(spans.map((span) => [span.spanId, span]));
      const flagsOf = (span: OtlpSpan): Record<string, string> => {
        const chain: OtlpSpan[] = [];
        for (
          let at: OtlpSpan | undefined = span;
          at && chain.length < 64 && !chain.includes(at);
          at = byId.get(at.parentSpanId)
        )
          chain.unshift(at);
        const flags: Record<string, string> = {};
        for (const { events } of chain)
          for (const event of events ?? []) {
            if (event.name !== "feature_flag.evaluation") continue;
            const attributes = attributesOf(event.attributes);
            const key = attributes["feature_flag.key"];
            const variant = first(
              attributes,
              "feature_flag.result.variant",
              "feature_flag.variant",
            );
            if (
              typeof key === "string" &&
              variant !== undefined &&
              (key in flags || Object.keys(flags).length < 20)
            )
              flags[key.slice(0, 200)] = short(variant);
          }
        return flags;
      };

      for (const span of spans) {
        if (!span.traceId || !span.spanId) continue;
        const attributes = attributesOf(span.attributes);
        const operation = attributes["gen_ai.operation.name"];
        const requested = attributes["gen_ai.request.model"];
        const kind =
          operation === "execute_tool"
            ? "tool"
            : ["invoke_agent", "create_agent", "invoke_workflow"].includes(
                  String(operation),
                )
              ? "agent"
              : operation !== undefined || requested !== undefined
                ? "generation"
                : null;
        if (!kind) continue;

        const model = short(
          first(attributes, "gen_ai.response.model", "gen_ai.request.model"),
        );
        const input = first(
          attributes,
          "gen_ai.usage.input_tokens",
          "gen_ai.usage.prompt_tokens",
        );
        const output = first(
          attributes,
          "gen_ai.usage.output_tokens",
          "gen_ai.usage.completion_tokens",
        );
        const provider = short(
          first(attributes, "gen_ai.provider.name", "gen_ai.system"),
        );
        const price = priceOf(provider, model);
        const cachedTokens = count(
          attributes["gen_ai.usage.cache_read.input_tokens"],
        );
        const billedCached = Math.min(cachedTokens, count(input));
        const content = (value: unknown) => {
          if (config.contentMode === "off") return "";
          let out = text(value).slice(0, 32768);
          if (config.contentMode === "redacted")
            for (const redaction of redactions)
              out = redaction.replaceAll(out, "[redacted]");
          return out.slice(0, 32768);
        };
        const started = nanoToSeconds(span.startTimeUnixNano) || Date.now() / 1000;
        const ended = Math.max(nanoToSeconds(span.endTimeUnixNano) ?? started, started);
        const failed = span.status?.code === 2;

        rows.push({
          traceId: span.traceId,
          spanId: span.spanId,
          parentSpanId: span.parentSpanId ?? "",
          kind,
          name:
            kind === "tool"
              ? short(attributes["gen_ai.tool.name"] ?? span.name)
              : (span.name ?? "").slice(0, 200),
          model,
          provider,
          inputTokens: count(input),
          outputTokens: count(output),
          reasoningTokens: count(
            attributes["gen_ai.usage.reasoning.output_tokens"],
          ),
          cachedTokens,
          costUsd:
            price && (input !== undefined || output !== undefined)
              ? ((count(input) - billedCached) * price.inputPerMTok +
                  billedCached *
                    (price.cacheReadPerMTok ?? price.inputPerMTok) +
                  count(output) * price.outputPerMTok) /
                1e6
              : null,
          latencyMs: Math.round((ended - started) * 1000),
          status:
            ["unknown", "ok", "error"][span.status?.code ?? 0] ?? "unknown",
          errorType: short(
            attributes["error.type"] ??
              (failed ? content(span.status?.message) : ""),
          ),
          userId: short(first(attributes, "user.id", "enduser.id")),
          sessionId: short(
            first(attributes, "gen_ai.conversation.id", "session.id"),
          ),
          release: short(resource["service.version"]),
          environment: short(
            first(
              resource,
              "deployment.environment.name",
              "deployment.environment",
            ),
          ),
          feature: short(
            first(
              attributes,
              "benemetrics.feature",
              "gen_ai.workflow.name",
              "gen_ai.agent.name",
            ),
          ),
          source: short(first(attributes, "benemetrics.source") ?? resource["service.name"]),
          finishReason: short(
            [attributes["gen_ai.response.finish_reasons"]].flat()[0],
          ),
          flags: flagsOf(span),
          input: content(
            kind === "tool"
              ? attributes["gen_ai.tool.call.arguments"]
              : attributes["gen_ai.input.messages"],
          ),
          output: content(
            kind === "tool"
              ? attributes["gen_ai.tool.call.result"]
              : attributes["gen_ai.output.messages"],
          ),
          startedAt: new Date(
            Number.isFinite(new Date(started * 1000).getTime())
              ? started * 1000
              : Date.now(),
          ).toISOString(),
        });
      }
    }
    return rows;
  } finally {
    for (const redaction of redactions) redaction.free();
  }
}

export function failureEvents(
  request: OtlpExportTraceServiceRequest,
): SentryEvent[] {
  return (request.resourceSpans ?? []).flatMap((resourceSpans) => {
    const resource = attributesOf(resourceSpans.resource?.attributes);
    const release = text(resource["service.version"]);
    const environment = text(
      first(resource, "deployment.environment.name", "deployment.environment"),
    );
    return (resourceSpans.scopeSpans ?? []).flatMap((scope) =>
      (scope.spans ?? []).flatMap((span) => {
        const raised = span.events?.find((event) => event.name === "exception");
        if (span.status?.code !== 2 && !raised) return [];
        const attributes = attributesOf(span.attributes);
        const name = (span.name || "unknown").slice(0, 200);
        const type =
          text(
            attributes["error.type"] ??
              attributesOf(raised?.attributes)["exception.type"],
          ).slice(0, 100) || "SpanFailed";
        const model = text(
          first(attributes, "gen_ai.response.model", "gen_ai.request.model"),
        );
        const provider = text(
          first(attributes, "gen_ai.provider.name", "gen_ai.system"),
        );
        return [
          {
            event_id: createHash("sha256")
              .update(`${span.traceId}:${span.spanId}`)
              .digest("hex")
              .slice(0, 32),
            level: "error",
            timestamp:
              nanoToSeconds(span.endTimeUnixNano) ?? Date.now() / 1000,
            ...(release && { release }),
            ...(environment && { environment }),
            exception: { values: [{ type, value: `${name} failed` }] },
            fingerprint: [name, type],
            tags: {
              ...(model && { model }),
              ...(provider && { provider }),
            },
            contexts: {
              trace: { trace_id: span.traceId, span_id: span.spanId },
            },
          },
        ];
      }),
    );
  });
}
