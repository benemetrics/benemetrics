import { renderToReadableStream } from "react-dom/server";
import { App } from "./src/App";

export async function renderPage(url: string, env: Record<string, string | undefined> = process.env) {
  const config = {
    OIDC_ISSUER: env.OIDC_ISSUER,
    OIDC_CLIENT_ID: env.OIDC_CLIENT_ID,
    OIDC_SCOPES: env.OIDC_SCOPES,
    OIDC_GROUPS_CLAIM: env.OIDC_GROUPS_CLAIM,
    OIDC_ADMIN_GROUP: env.OIDC_ADMIN_GROUP,
    OIDC_ALLOW_INSECURE_HTTP: env.OIDC_ALLOW_INSECURE_HTTP,
  };
  const location = new URL(url);
  const stream = await renderToReadableStream(
    <html lang="en">
      <head>
        <meta charSet="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <meta name="description" content="Error monitoring, stack traces, feature-flag experiments and alerts." />
        {Object.entries(config).map(([name, value]) => value && <meta key={name} data-oidc="" name={name} content={value} />)}
        <link rel="icon" href="/assets/favicon.ico" type="image/x-icon" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&family=Space+Grotesk:wght@400;500;600;700&display=swap" />
        <link rel="stylesheet" href="/assets/main.css" />
      </head>
      <body>
        <div id="root"><App location={location.pathname + location.search} /></div>
        <script type="module" src="/assets/main.js" />
      </body>
    </html>,
  );
  return new Response(stream, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
