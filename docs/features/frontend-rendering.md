# Frontend rendering

Elysia renders the requested React route to an HTML stream. Data shown in the
application still loads from its API routes in the browser after hydration.
Browser session tokens stay in session storage; the server renders the initial
page without user-specific permissions and the browser applies them after
hydration and OIDC startup.

The HTML contains only these public runtime settings: `OIDC_ISSUER`,
`OIDC_CLIENT_ID`, `OIDC_SCOPES`, `OIDC_GROUPS_CLAIM`, `OIDC_ADMIN_GROUP`, and
`OIDC_ALLOW_INSECURE_HTTP`. React escapes their values in meta tags. Never add
client secrets or other private settings to this list. The HTML is not cached;
the JavaScript and CSS are built once and do not contain deployment settings.

`bun run dev` rebuilds frontend assets when frontend files change. Refresh the
browser to load the new assets. The backend continues to reload with Bun.
