# Benemetrics

A lightweight, self-hosted alternative to Sentry. Point your existing Sentry
SDKs (or `sentry-cli`) at it and get error tracking, performance metrics,
session replay, logs, alerting and feature flags with experiment results, on
infrastructure you own.

## Features

- **Error tracking**: issues grouped from events, with source map
  de-minification and releases ([apps](docs/features/apps.md),
  [releases](docs/features/releases.md)).
- **Performance metrics**: transactions, web vitals and SDK measurements, plus
  Prometheus scraping and OTLP spans, shown as editable metric cards
  ([performance metrics](docs/features/performance-metrics.md)).
- **Session replay** and **logs**, per app.
- **Alerting**: threshold rules that notify email, Slack, Microsoft Teams,
  PagerDuty, Opsgenie, VictorOps, Rocket.Chat or a webhook.
- **Feature flags** served over [OFREP](https://openfeature.dev/specification/appendix-c),
  where every active flag is also an experiment with results
  ([feature flags](docs/features/feature-flags.md)).
- **Projects and access**: apps grouped into projects, with read or write
  access granted to users and identity-provider groups
  ([projects](docs/features/projects.md)).
- **OpenID Connect sign-in**, with no local passwords.

## How it fits together

```
 Sentry SDKs ──▶ API (Bun, Elysia) ──▶ NATS JetStream ──▶ ClickHouse
                    │  ▲                                     events, metrics
 Browser UI ◀───────┘  └── consumer (issue and alert consumers, jobs)
                    │
                    ├──▶ Postgres    projects, apps, flags, rules, jobs
                    ├──▶ Valkey      cache only, never the source of truth
                    └──▶ S3 store    replays and source maps
```

The API serves the UI and the ingest endpoints. Ingested events are buffered in
NATS JetStream until ClickHouse consumes them, so a spike does not fall on the
database. A second process, the consumer (`backend/consumer-entry.ts`), runs
the issue and alert consumers and the background jobs. The Helm chart deploys
it; the compose files start only the API, so run it yourself
(`bun backend/consumer-entry.ts`) when you need jobs such as deleting a
project to finish.

## Quick start

You need Docker with Compose. Sign-in is OpenID Connect only, and the compose
files include a demo Keycloak realm for development (`sso@example.com`,
password `sentry`, member of the `backend-team` group).

```
docker compose up -d      # the full stack, from docker-compose.yml
```

The API and the UI are then on <http://localhost:31337>, Keycloak on
<http://localhost:8080> and the object store console on
<http://localhost:9101>. The compose files ship development passwords; do not
expose them.

Tell the API which provider to trust and who may administer:

| Variable                   | Meaning                                                   |
| -------------------------- | --------------------------------------------------------- |
| `OIDC_ISSUER`              | The provider's issuer URL                                 |
| `OIDC_CLIENT_ID`           | The client the UI signs in with                           |
| `OIDC_ADMIN_GROUP`         | The group whose members administer (default `admin`)      |
| `OIDC_ALLOW_INSECURE_HTTP` | Set to `true` for a plain-HTTP provider, development only |

The issuer must be reachable from both the browser and the API container, so
`localhost` does not work for a provider running next to it in compose.
`docker-compose.dev.yml` sets these for its Keycloak; adjust the issuer address
there to your machine's.

## Send it data

Create a project and an app in the UI, then point a Sentry SDK at the app's
DSN:

```js
Sentry.init({ dsn: "<the app's DSN>" });
```

A browser (a `frontend` app) can only reach it from the origins its app lists
under **Allowed origins** in the app's edit form; a new app lists none. See
[docs/features/apps.md](docs/features/apps.md).

### Demo data

To fill a development platform with demo data, sign in as an admin and run:

```
bun run demo:seed --password <admin password>     # a demo project with apps, issues, logs, replays, source maps
bun run demo:publish --password <admin password>  # keeps sending; serves /metrics on :9464
```

Both take `--url` (default `http://localhost:3000`) and `--user`. The publisher
needs to be reachable from the API as `localhost:9464`: it is the scrape target
of the demo service app. The seed also uploads the source maps that the web and
server errors need, and links the IdP group `frontend-team` (`--group`)
read-only to the demo project, so a second user can be tried against it.

## Deploy it

The Helm chart in `helm/benemetrics` installs the API, the side-effects
consumer and, optionally, every dependency:

```
helm install benemetrics oci://ghcr.io/benemetrics/charts/benemetrics \
  --set oidc.issuer=https://idp.example.com/realms/benemetrics \
  --set oidc.clientId=benemetrics
```

The chart runs the image of its `appVersion`; set `image.tag` to run another
one. Release candidates ship as pre-release charts, which Helm installs only
when asked: pass `--version 0.2.1-rc1` (or `--devel` for the latest).

See [docs/features/deployment.md](docs/features/deployment.md) for values,
secrets, upgrades, network policies and how a release is published.

## Develop

`docker-compose.dev.yml` runs every dependency and the API in dev mode, with
the source tree mounted and reloaded on change. To run the API on the host
instead, use its dependencies and `bun run dev`:

```
bun install
bun run dev                # API and UI on :31337, rebuilds the frontend on change
```

Checks:

```
bun run typecheck
bun run test:unit          # mocked, fast
bun run test:dao           # queries, against a real Postgres
bun run test:integration   # flows across services
bun run test:e2e           # real browser and server
```

The tests need the services in `docker-compose.dev.yml`.

| Directory        | Contents                                      |
| ---------------- | --------------------------------------------- |
| `backend/`       | API routes, ingest, alerting, background jobs |
| `frontend/`      | The React UI, rendered by the API             |
| `db/`            | Postgres schema, migrations and queries       |
| `clickhouse/`    | ClickHouse tables and the NATS ingestion      |
| `shared/`        | Code used by both sides                       |
| `helm/`          | The Helm chart                                |
| `docs/features/` | What each feature does and does not do        |

Feature behavior is described in [docs/features](docs/features); read the
relevant page before changing a feature.

## License

[MIT](LICENSE)
