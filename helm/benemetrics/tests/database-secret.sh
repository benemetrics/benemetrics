#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
args=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

rendered="$(helm template test "$chart" "${args[@]}" --set dependencies.postgres.enabled=false --set database.existingSecret=managed-db --set database.existingSecretKey=connection-uri)"
for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${args[@]}" --set dependencies.postgres.enabled=false --set database.existingSecret=managed-db --set database.existingSecretKey=connection-uri --show-only "templates/$deployment-deployment.yaml")"
  reference="$(grep -A5 'name: DATABASE_URL' <<<"$pod")"
  grep -q 'name: "managed-db"' <<<"$reference"
  grep -q 'key: "connection-uri"' <<<"$reference"
done
secret="$(printf '%s\n' "$rendered" | sed -n '/^kind: Secret/,/^---/p')"
! grep -q '^  database-url:' <<<"$secret"

default_key="$(helm template test "$chart" "${args[@]}" --set dependencies.postgres.enabled=false --set database.existingSecret=managed-db --show-only templates/backend-deployment.yaml)"
grep -A5 'name: DATABASE_URL' <<<"$default_key" | grep -q 'key: "url"'

if helm template test "$chart" "${args[@]}" --set database.url=postgres://example/db --set database.existingSecret=managed-db >/dev/null 2>&1; then
  echo 'database.url and database.existingSecret must not both be set' >&2
  exit 1
fi
if helm template test "$chart" "${args[@]}" --set database.existingSecret=managed-db --set database.existingSecretKey= >/dev/null 2>&1; then
  echo 'database.existingSecretKey must not be empty' >&2
  exit 1
fi
if helm template test "$chart" "${args[@]}" --set database.existingSecret=test-benemetrics-secrets >/dev/null 2>&1; then
  echo 'database.existingSecret must not refer to the chart-managed Secret' >&2
  exit 1
fi

bundled="$(helm template test "$chart" "${args[@]}" --show-only templates/backend-deployment.yaml)"
grep -A5 'name: DATABASE_URL' <<<"$bundled" | grep -q 'key: "database-url"'
direct="$(helm template test "$chart" "${args[@]}" --set dependencies.postgres.enabled=false --set database.url=postgres://example/db --show-only templates/secret.yaml)"
grep -q 'database-url: "postgres://example/db"' <<<"$direct"
escaped="$(helm template test "$chart" "${args[@]}" --set-string 'database.password=p@ss:word/part+ x%#' --show-only templates/secret.yaml)"
grep -q 'database-url: "postgres://benemetrics:p%40ss%3Aword%2Fpart%2B%20x%25%23@test-benemetrics-postgres:5432/benemetrics"' <<<"$escaped"
