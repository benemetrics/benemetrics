# Contributing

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

The API serves the UI and its API. The ingest API (`backend/ingest-entry.ts`) serves the endpoints SDKs reach with a DSN. Ingested events are buffered in
NATS JetStream until ClickHouse consumes them, so a spike does not fall on the
database. A third process, the consumer (`backend/consumer-entry.ts`), runs
the issue and alert consumers and the background jobs. The Helm chart deploys
all three and the compose files start them. On the host, run each yourself
(`bun run dev:ingest`, `bun backend/consumer-entry.ts`) when you need SDK
traffic or jobs such as deleting a project to finish.

## Develop

`docker-compose.dev.yml` runs every dependency and the API in dev mode, with
the source tree mounted and reloaded on change. To run the API on the host
instead, use its dependencies and `bun run dev`:

```
bun install
bun run dev                # API and UI on :31337, rebuilds the frontend on change
bun run dev:ingest         # ingest API on :31338 (OTLP/gRPC on :4317)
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
