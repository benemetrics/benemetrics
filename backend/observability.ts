import { AsyncLocalStorage } from "node:async_hooks";
import { getDefaultCurrentScope, getDefaultIsolationScope, setAsyncContextStrategy } from "@sentry/core";
import {
  BunClient,
  Scope,
  continueTrace,
  defaultStackParser,
  getActiveSpan,
  getCurrentScope,
  getRootSpan,
  makeFetchTransport,
  startSpan,
  withScope,
} from "@sentry/bun";

export type SpanOptions = {
  name: string;
  op: string;
  attributes?: Record<string, string | number | boolean>;
};

export type Observability = {
  enabled: boolean;
  report(error: unknown): void;
  span<T>(options: SpanOptions, run: () => T): T;
  traceRequest(request: Request, run: () => Promise<Response>): Promise<Response>;
  nameRequest(name: string): void;
  annotate(attributes: Record<string, string | number | boolean>): void;
  flush(timeoutMs?: number): Promise<boolean>;
};

const disabled: Observability = {
  enabled: false,
  report: () => {},
  span: (_options, run) => run(),
  traceRequest: (_request, run) => run(),
  nameRequest: () => {},
  annotate: () => {},
  flush: async () => true,
};

export function createObservability(dsn: string | undefined): Observability {
  if (!dsn) return disabled;
  const client = new BunClient({
    dsn,
    tracesSampleRate: 1,
    integrations: [],
    transport: makeFetchTransport,
    stackParser: defaultStackParser,
  });
  client.init();
  const contexts = new AsyncLocalStorage<{ scope: Scope; isolationScope: Scope }>();
  const context = () => contexts.getStore() ?? { scope: getDefaultCurrentScope(), isolationScope: getDefaultIsolationScope() };
  setAsyncContextStrategy({
    getCurrentScope: () => context().scope,
    getIsolationScope: () => context().isolationScope,
    withScope: (callback) => {
      const scope = context().scope.clone();
      return contexts.run({ scope, isolationScope: context().isolationScope }, () => callback(scope));
    },
    withSetScope: (scope, callback) => contexts.run({ scope, isolationScope: context().isolationScope }, () => callback(scope)),
    withIsolationScope: (callback) => {
      const isolationScope = context().isolationScope.clone();
      return contexts.run({ scope: context().scope, isolationScope }, () => callback(isolationScope));
    },
    withSetIsolationScope: (isolationScope, callback) =>
      contexts.run({ scope: context().scope, isolationScope }, () => callback(isolationScope)),
  });
  const scope = new Scope();
  scope.setClient(client);
  return {
    enabled: true,
    report: (error) => {
      const current = getCurrentScope();
      (current.getClient() === client ? current : scope).captureException(error);
    },
    span: (options, run) =>
      getCurrentScope().getClient() === client ? startSpan({ ...options, onlyIfParent: true }, run) : run(),
    traceRequest: (request, run) =>
      withScope(scope, () =>
        continueTrace(
          {
            sentryTrace: request.headers.get("sentry-trace") ?? undefined,
            baggage: request.headers.get("baggage") ?? undefined,
          },
          () =>
            startSpan(
              {
                name: `${request.method} ${new URL(request.url).pathname}`,
                op: "http.server",
                forceTransaction: true,
                attributes: { "sentry.source": "url", "http.request.method": request.method },
              },
              async (span) => {
                const response = await run();
                span.setAttribute("http.response.status_code", response.status);
                if (response.status >= 500) span.setStatus({ code: 2 });
                return response;
              },
            ),
        ),
      ),
    nameRequest: (name) => {
      const active = getActiveSpan();
      if (!active || getCurrentScope().getClient() !== client) return;
      const root = getRootSpan(active);
      root.updateName(name);
      root.setAttribute("sentry.source", "route");
    },
    annotate: (attributes) => {
      if (getCurrentScope().getClient() === client) getActiveSpan()?.setAttributes(attributes);
    },
    flush: async (timeoutMs = 2000) => {
      try {
        return await client.flush(timeoutMs);
      } catch {
        return false;
      }
    },
  };
}

export const observability = createObservability(process.env.SENTRY_DSN);

if (observability.enabled) {
  for (const event of ["uncaughtException", "unhandledRejection"] as const) {
    process.on(event, async (error) => {
      console.error(error);
      observability.report(error);
      await observability.flush();
      process.exit(1);
    });
  }
}
