#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
args=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

rendered="$(helm template test "$chart" "${args[@]}" --set dependencies.clickhouse.enabled=false --set clickhouse.host=clickhouse --set clickhouse.existingSecret=managed-clickhouse --set clickhouse.existingSecretKey=credential)"
for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${args[@]}" --set dependencies.clickhouse.enabled=false --set clickhouse.host=clickhouse --set clickhouse.existingSecret=managed-clickhouse --set clickhouse.existingSecretKey=credential --show-only "templates/$deployment-deployment.yaml")"
  reference="$(grep -A5 'name: CLICKHOUSE_PASSWORD' <<<"$pod")"
  grep -q 'name: "managed-clickhouse"' <<<"$reference"
  grep -q 'key: "credential"' <<<"$reference"
done
secret="$(printf '%s\n' "$rendered" | sed -n '/^kind: Secret/,/^---/p')"
! grep -q '^  clickhouse-password:' <<<"$secret"

default_key="$(helm template test "$chart" "${args[@]}" --set clickhouse.existingSecret=managed-clickhouse --show-only templates/backend-deployment.yaml)"
grep -A5 'name: CLICKHOUSE_PASSWORD' <<<"$default_key" | grep -q 'key: "password"'

if helm template test "$chart" "${args[@]}" --set clickhouse.password=example --set clickhouse.existingSecret=managed-clickhouse >/dev/null 2>&1; then
  echo 'clickhouse.password and clickhouse.existingSecret must not both be set' >&2
  exit 1
fi
if helm template test "$chart" "${args[@]}" --set clickhouse.existingSecret=managed-clickhouse --set clickhouse.existingSecretKey= >/dev/null 2>&1; then
  echo 'clickhouse.existingSecretKey must not be empty' >&2
  exit 1
fi
if helm template test "$chart" "${args[@]}" --set clickhouse.existingSecret=test-benemetrics-secrets >/dev/null 2>&1; then
  echo 'clickhouse.existingSecret must not refer to the chart-managed Secret' >&2
  exit 1
fi

bundled="$(helm template test "$chart" "${args[@]}" --show-only templates/backend-deployment.yaml)"
grep -A5 'name: CLICKHOUSE_PASSWORD' <<<"$bundled" | grep -q 'key: "clickhouse-password"'
direct="$(helm template test "$chart" "${args[@]}" --set dependencies.clickhouse.enabled=false --set clickhouse.host=clickhouse --set clickhouse.password=external-password --show-only templates/secret.yaml)"
grep -q 'clickhouse-password: "external-password"' <<<"$direct"
