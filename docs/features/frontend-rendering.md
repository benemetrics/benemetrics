# Frontend rendering

Elysia renders the requested React route to an HTML stream. Data shown in the
application still loads from its API routes in the browser after hydration.
The browser calls them through an Eden client typed from the backend's `App`
type (`frontend/src/lib/client.ts`), so the types of every response, query and
body come from the routes themselves; the frontend declares no copies. A
request outside 2xx throws an `ApiError`, and a 401 refreshes the session once
and retries.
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
