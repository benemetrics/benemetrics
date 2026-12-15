# Benemetrics

A lightweight, self-hosted alternative to Sentry: error tracking, performance
metrics, session replay, alerting and feature flags with experiment results,
on Bun, Postgres, ClickHouse, NATS JetStream, Valkey and an S3-compatible
object store. Sentry SDKs and `sentry-cli` work against it.

## Run it locally

```
docker compose up -d      # the full stack, from docker-compose.yml
```

The compose files ship development passwords. For development with the API on
the host, use `docker-compose.dev.yml` and `bun run dev`.

Sign-in is OpenID Connect only: set `OIDC_ISSUER`, `OIDC_CLIENT_ID` and, for
who may administer, `OIDC_ADMIN_GROUP`.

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

## Send it data

Create a project and an app in the UI, then point a Sentry SDK at the app's
DSN. A browser (a `frontend` app) can only reach it from the origins its app
lists under **Allowed origins** in the app's edit form; a new app lists none.
See [docs/features/apps.md](docs/features/apps.md).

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

## Develop

```
bun install
bun run typecheck
bun run test:unit          # mocked, fast
bun run test:dao           # queries, against a real Postgres
bun run test:integration   # flows across services
bun run test:e2e           # real browser and server
```

The tests need the services in `docker-compose.dev.yml`. Feature behavior is
described in [docs/features](docs/features).

## License

[MIT](LICENSE)
