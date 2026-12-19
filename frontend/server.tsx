import { Bug } from "lucide-react";
import type { ServerMetadata } from "openid-client";
import { renderToReadableStream } from "react-dom/server";
import { App } from "./src/App";

const signInScript = (authorizationEndpoint: string, clientId: string, scope: string) =>
  String.raw`try{var p,callback=location.pathname.replace(/\/+$/,"")==="/auth/callback";window.signIn=function(){return p||(p=(/[?&]auth_error=/.test(location.search)?Promise.resolve(false):Promise.resolve().then(function(){var s=sessionStorage,b=function(a){return btoa(String.fromCharCode.apply(0,new Uint8Array(a))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=/g,"")},v=b(crypto.getRandomValues(new Uint8Array(32))),t=b(crypto.getRandomValues(new Uint8Array(16)));return crypto.subtle.digest("SHA-256",new TextEncoder().encode(v)).then(function(h){var u=new URL(${JSON.stringify(authorizationEndpoint)});u.searchParams.set("client_id",${JSON.stringify(clientId)});u.searchParams.set("redirect_uri",location.origin+"/auth/callback");u.searchParams.set("response_type","code");u.searchParams.set("scope",${JSON.stringify(scope)});u.searchParams.set("state",t);u.searchParams.set("code_challenge",b(h));u.searchParams.set("code_challenge_method","S256");s.setItem("benemetrics.oidc.state",t);s.setItem("benemetrics.oidc.verifier",v);if(!callback)s.setItem("benemetrics.oidc.returnTo",location.pathname+location.search+location.hash);location.assign(u.href);return true})})).catch(function(e){p=0;throw e}))};var s=sessionStorage,c=s.getItem("benemetrics.credential"),x=Number(s.getItem("benemetrics.expires"));if(!c||x&&Date.now()>=x-3e4){document.documentElement.classList.add("signing-in");window.addEventListener("pageshow",function(e){if(e.persisted)location.reload()});if(!callback&&(!c||!s.getItem("benemetrics.refresh")))window.signIn()}}catch(e){}`.replaceAll("<", "\\u003c");

export async function renderPage(url: string, metadata?: ServerMetadata, method = "GET") {
  const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
  if (method === "HEAD") return new Response(null, { headers });
  const signIn = metadata?.authorization_endpoint && process.env.OIDC_CLIENT_ID;
  const config = {
    OIDC_CLIENT_ID: process.env.OIDC_CLIENT_ID,
    OIDC_SCOPES: process.env.OIDC_SCOPES,
    OIDC_GROUPS_CLAIM: process.env.OIDC_GROUPS_CLAIM,
    OIDC_ADMIN_GROUP: process.env.OIDC_ADMIN_GROUP,
    OIDC_ALLOW_INSECURE_HTTP: process.env.OIDC_ALLOW_INSECURE_HTTP,
    SENTRY_DSN_FRONTEND: process.env.SENTRY_DSN_FRONTEND,
    OIDC_METADATA: signIn
      ? JSON.stringify({
          issuer: metadata.issuer,
          token_endpoint: metadata.token_endpoint,
          end_session_endpoint: metadata.end_session_endpoint,
          authorization_response_iss_parameter_supported: metadata.authorization_response_iss_parameter_supported,
        })
      : undefined,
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
        {signIn && (
          <script
            dangerouslySetInnerHTML={{
              __html: signInScript(
                metadata.authorization_endpoint!,
                process.env.OIDC_CLIENT_ID!,
                ["openid", "groups", ...(process.env.OIDC_SCOPES ?? "").split(/\s+/)]
                  .filter((name, index, all) => name.length > 0 && all.indexOf(name) === index)
                  .join(" "),
              ),
            }}
          />
        )}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem("theme");if(t?t==="dark":matchMedia("(prefers-color-scheme: dark)").matches)document.documentElement.classList.add("dark")}catch(e){}`,
          }}
        />
      </head>
      <body>
        {signIn && (
          <div id="splash">
            <Bug />
            <span>benemetrics<span className="blink">_</span></span>
          </div>
        )}
        <div id="root"><App location={location.pathname + location.search} /></div>
        <script type="module" src="/assets/main.js" />
      </body>
    </html>,
  );
  return new Response(stream, { headers });
}
