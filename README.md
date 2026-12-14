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

See [docs/features/deployment.md](docs/features/deployment.md) for values,
secrets, upgrades, network policies and how a release is published.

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
