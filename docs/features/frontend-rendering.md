# Frontend rendering

Elysia renders the requested React route to an HTML stream. Data shown in the
application still loads from its API routes in the browser after hydration.
The server renders deep links when Elysia finds no matching route. API and
asset URLs keep their JSON 404 responses. HEAD requests for pages return the
page headers without rendering React.
The browser calls them through an Eden client typed from the backend's `App`
type (`frontend/src/lib/client.ts`), so the types of every response, query and
body come from the routes themselves; the frontend declares no copies. A
request outside 2xx throws an `ApiError`, and a 401 refreshes the session once
and retries.
Fifteen seconds before the ID token expires, a timer swaps the session's tokens with
the refresh token in the background and schedules the next swap, so a request
rarely meets a 401. It needs the provider to issue a refresh token (most ask
for the `offline_access` scope, which goes in `OIDC_SCOPES`); without one, or
when the swap fails, the first 401 after the token expires sends the browser
to the provider and back.
Browser session tokens stay in session storage; the server renders the initial
page without user-specific permissions and the browser applies them after
hydration and OIDC startup.

A provider's redirect back to `/auth/callback` is rendered by the server as an
empty page, so the browser hydrates at that URL first: `bootstrapOidc()` stores
the tokens and returns where the page goes next, and `main.tsx` moves there
after the first commit. Replacing the URL before hydration would make the
first client render differ from the server's HTML.

The backend discovers the provider once at startup (`backend/auth.ts`, which
also takes the JWKS URI from it) and puts the metadata in a `<meta>` tag of
every page, so the browser never makes a discovery request: `oidc.ts` builds
its `Configuration` from that tag. Only what the browser uses is sent (the
issuer, the token endpoint, the end-session endpoint and whether the provider
sends `iss` on its redirects, which the code exchange checks). The metadata is
fetched once, so a provider that moves an endpoint needs the backend restarted.

The server cannot know the session, so with sign-in configured an inline
script in the `<head>` (`frontend/server.tsx`) checks session storage before
anything paints. With no token, it sends the browser to the provider's
authorization endpoint at once (PKCE, state and the return path included),
without waiting for the bundle, whichever route was asked for. An expired
token with no refresh token goes the same way. In those cases, and while the
app swaps an expired token for a new one or exchanges a callback code, the
script adds the `signing-in` class to `<html>`: a full-screen splash with the
logo and the name replaces the page (the `#splash` element sits outside
`#root`, so hydration is unaffected). `main.tsx` removes the class once
`bootstrapOidc()` settles. When that call answers `null` the browser is
leaving for the provider: nothing hydrates and the page is never shown. A
provider error (`?auth_error=1`) answers `undefined`, so the app renders
instead of looping, and the script does not redirect on it or on the
callback.

The script is the only place that starts a login: it defines `window.signIn()`
(PKCE, state and return path; answers `false` after a provider error), and
`oidc.ts` calls it when a token cannot be swapped, on a 401 that cannot be
recovered and when the provider has no end-session endpoint. A repeated call
returns the first one's result, so the bundle loading while the redirect is
under way does not replace the stored state. A page restored from the
back/forward cache while leaving reloads, so the splash cannot stay. Without
`crypto.subtle` (a plain-http origin that is not localhost) no login can start.

Signing out clears those tokens and sends the browser to the provider's
`end_session_endpoint` with the ID token as `id_token_hint` and the app's root
as `post_logout_redirect_uri`, so the provider's own session ends too; the OIDC
client must allow that redirect URI. Starting a login while the provider's
session lives would sign the user straight back in. A provider without an end
session endpoint gets the plain login redirect.

A list that links to a page passes the row it already holds in the link's
navigation state (the project cards to the project page, a project's app cards
to the app page, an event row to the event page). The project crumb of the app
and flags pages passes the project they loaded, so going back up the
breadcrumbs shows the project page at once. The page reads it with `useKnown`, shows the name, the counts
and the tabs at once, and puts an inline loader where the rest is still loading.
The row is used only while the page's own request is running and only when its
id is the URL's; a page opened by its URL has no row and shows its loader until
the request answers. The list rows carry no `canWrite`, so the write controls
appear when the request answers.

The HTML contains only these public runtime settings: `OIDC_CLIENT_ID`,
`OIDC_SCOPES`, `OIDC_GROUPS_CLAIM`, `OIDC_ADMIN_GROUP`,
`OIDC_ALLOW_INSECURE_HTTP`, `SENTRY_DSN_FRONTEND` and `OIDC_METADATA` (the
provider's public endpoints, present only when sign-in is configured). React escapes their values in meta tags. Never add
client secrets or other private settings to this list. The HTML is not cached;
the JavaScript and CSS are built once and do not contain deployment settings.

The production build is split (`splitting` in `frontend/build.ts`): the entry
and the code it shares load first, and the rarely opened pages (settings,
notifications, flags, alerts, releases, log and metrics setup) and the replay
player (`rrweb-player`) load when they are opened. The pages of the main
flow (projects, apps, issues, events, performance) stay in the entry: a lazy
page would wait for the page's own script until the router has rendered. The
log setup page brings the regex engine (`rregex`, a 1.2 MB wasm file) with it,
so no other page loads it.

The header's Settings gear shows for admins only, and `/settings/*` sends any
other signed-in user to the projects page (the guard waits for a signed-in
user, since the server render and the first hydration pass know none). The
backend's settings routes are admin-only regardless.

The header has a sun/moon button that switches between the light and dark
themes. The dark theme is the `.dark` class on `<html>`, which swaps the colour
variables in `frontend/src/styles.css`. The choice is kept in `localStorage`
(`theme`: `light` or `dark`); with none saved, the browser's
`prefers-color-scheme` decides, read once per page load. A small inline script
in the `<head>` (`frontend/server.tsx`) sets the class before the first paint,
so the server-rendered page, which knows nothing of the user, does not flash the
wrong theme. The button shows both icons and lets the `dark:` variant pick one,
so it hydrates the same in either theme.

The favicon is the header's bug icon in the primary blue: `frontend/public/favicon.svg`
(served at `/favicon.svg`, switching to the dark theme's blue with the browser's
`prefers-color-scheme`) with `favicon.ico` (16, 32 and 48 px) as the fallback.

The two fonts (Space Grotesk and JetBrains Mono, variable, Latin and Latin
Extended) are served from `/assets`, copied by the build from the
`@fontsource-variable` packages with a content hash in each name, so they are
cached for good like the other hashed assets. `frontend/src/styles.css`
declares them under `/assets/fonts/`, and the build rewrites those URLs to the
hashed names. The page asks no other origin for its fonts, and no render-blocking request
leaves the server.

`bun run dev` rebuilds frontend assets when frontend files change. Refresh the
browser to load the new assets. The backend continues to reload with Bun.
