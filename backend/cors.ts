import { Elysia } from "elysia";

const publicPath =
  /^\/(ofrep\/v1\/|api\/(benemetrics\/flags\/track$|[^/]+\/(logs|envelope|store|otlp\/v1\/traces)\/?$))/;

export const publicCors = new Elysia({ name: "public-cors" }).onRequest(
  ({ request, set }) => {
    if (!publicPath.test(new URL(request.url).pathname)) return;
    set.headers["access-control-allow-origin"] = "*";
    set.headers["access-control-expose-headers"] = "*";
    if (request.method !== "OPTIONS") return;
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers":
          request.headers.get("access-control-request-headers") ?? "",
        "access-control-max-age": "86400",
      },
    });
  },
);
