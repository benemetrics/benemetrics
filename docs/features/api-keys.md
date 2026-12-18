# API keys

An app's **API key** lets scripts, notebooks and other tools read that app's
metrics without a signed-in user. Admins manage the key on the app's page.

## Managing the key

An API key belongs to one app and can read nothing else. It is created and
revoked by administrators, like the source map upload token ([apps](apps.md)).

| Route                                    | Who    | Does                                                                         |
| ---------------------------------------- | ------ | ---------------------------------------------------------------------------- |
| `GET /api/apps/:appId/query-key`         | admins | `{ tokenPrefix, lastUsedAt }`; 404 when the app has no key                   |
| `POST /api/apps/:appId/query-key/rotate` | admins | Creates the key, or replaces it; returns `{ token, tokenPrefix, lastUsedAt }` |
| `DELETE /api/apps/:appId/query-key`      | admins | Revokes it; 200 also when there is none                                      |

The key is `bmq_` followed by 32 hex characters. It is shown once, in the answer
to `rotate`; only its SHA-256 hash and its first 8 characters are stored (table
`app_query_keys`). An app of any platform may have one. A rotation or a
revocation applies at once. The answer for a key is cached for up to 300 s, so
the key of a deleted app or project may still answer until that expires, as the
app's ingest key does ([projects](projects.md)); `lastUsedAt` is current to
within the same 300 s.

Admins see an **API** tab on every app (any platform); non-admins never see it
or request the key, and its URL redirects them to the app's issues. The tab
holds the key's panel and the reference for the routes below. The panel shows
the key's prefix and when it was last used, **Create key** when there is none,
and rotate and revoke buttons (each asks first). A new key is shown once, with
a copy button, and disappears when dismissed or when another app is opened. With
a key it also shows an example `curl` (the app's own URL, the key itself right
after it is created). Beneath it the tab documents the authentication header
and each readable route with its parameters, a `curl` for the app and an example
answer.

## Reading metrics

The key, as `Authorization: ApiKey <key>`, is accepted by the same routes the
UI reads, for its own app only (any other app is a 404):

| Route (under `/api/apps/:appId`)         | Gives                                                              |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `GET /metrics/stats?metric=duration`     | `count`, `mean`, `p50`–`p99`, `latest` over the window             |
| `GET /metrics/series?metric=duration`    | Bucketed points of one metric                                      |
| `GET /metrics/breakdown?metric=duration` | One row per dimension (say per transaction)                        |
| `GET /crash-free`                        | `{ sessionCount, crashedSessionCount }` over the app's active releases |
| `GET /releases`, `GET /releases/totals`  | The releases, with their sessions and crashes, and their totals     |
| `GET /measurements`                      | The measurement names (`lcp`, `inp`, …) the app has samples of     |

Their parameters and answers are those of [performance metrics](performance-metrics.md)
and [releases](releases.md). Every other route is a 403 for a key, the project
routes included, and a key never writes.

```
curl "https://benemetrics.example.com/api/apps/$APP_ID/metrics/stats?metric=duration&from=2026-12-16T00:00:00Z" \
  -H "Authorization: ApiKey bmq_0123456789abcdef0123456789abcdef"
```
