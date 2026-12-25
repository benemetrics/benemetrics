import { Elysia } from "elysia";
import type { Observability } from "./observability";

export const isTraced = (request: Request) => new URL(request.url).pathname.startsWith("/api/");

export function requestTracing(observability: Observability) {
  const plugin = new Elysia({ name: "request-tracing" });
  if (!observability.enabled) return plugin;
  const named = new WeakSet<Request>();
  return plugin
    .wrap((fn: any) => (request: Request) =>
      isTraced(request)
        ? observability.traceRequest(request, async () => {
            const response = await fn(request);
            if (!named.has(request)) observability.nameRequest(`${request.method} /api/*`);
            return response;
          })
        : fn(request),
    )
    .onAfterHandle({ as: "global" }, ({ request, route }) => {
      named.add(request);
      observability.nameRequest(`${request.method} ${route}`);
    })
    .onError({ as: "global" }, ({ request, route, code }) => {
      named.add(request);
      observability.nameRequest(`${request.method} ${code === "NOT_FOUND" ? "/api/*" : route}`);
    });
}
