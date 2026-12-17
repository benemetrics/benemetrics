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
  return plugin
    .wrap((fn: any) => (request: Request) =>
      isTraced(request) ? observability.traceRequest(request, async () => fn(request)) : fn(request),
    )
    .onAfterHandle({ as: "global" }, ({ request, route }) => {
      observability.nameRequest(`${request.method} ${route}`);
    })
    .onError({ as: "global" }, ({ request, route, code }) => {
      observability.nameRequest(`${request.method} ${code === "NOT_FOUND" ? "/api/*" : route}`);
    });
}
