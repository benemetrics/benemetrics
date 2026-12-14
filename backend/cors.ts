import { Elysia } from "elysia";
import { authorizedApp } from "./auth";

const publicPath =
  /^\/(ofrep\/v1\/|api\/(benemetrics\/flags\/track$|[^/]+\/(logs|envelope|store|otlp\/v1\/traces)\/?$))/;

export const publicCors = new Elysia({ name: "public-cors" }).onRequest(
  async ({ request, set }) => {
    const origin = request.headers.get("origin");
    if (!origin || !publicPath.test(new URL(request.url).pathname)) return;
    const found = await authorizedApp({ request }).catch(() => null);
    if (!found?.app.allowedOrigins.includes(origin)) return;
    set.headers["access-control-allow-origin"] = origin;
    set.headers["access-control-expose-headers"] = "*";
    set.headers["vary"] = "origin";
    if (request.method !== "OPTIONS") return;
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": origin,
        vary: "origin",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers":
          request.headers.get("access-control-request-headers") ?? "",
        "access-control-max-age": "86400",
      },
    });
  },
);
