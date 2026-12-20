import { Elysia } from "elysia";
import type { Observability } from "./observability";
import { publicRoutes } from "./routes/public";

const withoutSlash = (path: string) => path.replace(/\/$/, "");

const publicPatterns = publicRoutes.routes.map(({ method, path }) => ({
  method,
  pattern: new URLPattern({ pathname: withoutSlash(`/api${path}`) }),
}));

export function isTraced(request: Request): boolean {
  const pathname = withoutSlash(new URL(request.url).pathname);
  return (
    pathname.startsWith("/api/") &&
    !publicPatterns.some(
      ({ method, pattern }) => (method === "ALL" || method === request.method) && pattern.test({ pathname }),
    )
  );
}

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
