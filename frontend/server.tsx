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
    SENTRY_DSN_FRONTEND: env.SENTRY_DSN_FRONTEND,
  };
  const location = new URL(url);
  const stream = await renderToReadableStream(
    <html lang="en">
      <head>
        <meta charSet="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <meta name="description" content="Error monitoring, stack traces, feature-flag experiments and alerts." />
        {Object.entries(config).map(([name, value]) => value && <meta key={name} data-oidc="" name={name} content={value} />)}
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="icon" href="/assets/favicon.ico" sizes="48x48" type="image/x-icon" />
        <link rel="stylesheet" href="/assets/main.css" />
        {env.OIDC_ISSUER && env.OIDC_CLIENT_ID && (
          <>
            <noscript><style>{"html{visibility:visible!important}"}</style></noscript>
            <script
              dangerouslySetInnerHTML={{
                __html: `try{var x=Number(sessionStorage.getItem("benemetrics.expires"));if(!sessionStorage.getItem("benemetrics.credential")||x&&Date.now()>=x-3e4)document.documentElement.style.visibility="hidden"}catch(e){}`,
              }}
            />
          </>
        )}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem("theme");if(t?t==="dark":matchMedia("(prefers-color-scheme: dark)").matches)document.documentElement.classList.add("dark")}catch(e){}`,
          }}
        />
      </head>
      <body>
        <div id="root"><App location={location.pathname + location.search} /></div>
        <script type="module" src="/assets/main.js" />
      </body>
    </html>,
  );
  return new Response(stream, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
