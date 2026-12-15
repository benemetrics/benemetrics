#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
args=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set dependencies.nats.enabled=false --set clickhouse.natsUrl=nats:4222 --set clickhouse.natsPassword=external-password)

for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${args[@]}" --set nats.existingSecret=managed-nats --set nats.existingSecretKey=endpoints --show-only "templates/$deployment-deployment.yaml")"
  reference="$(grep -A5 'name: NATS_SERVERS' <<<"$pod")"
  grep -q 'name: "managed-nats"' <<<"$reference"
  grep -q 'key: "endpoints"' <<<"$reference"
done

default_key="$(helm template test "$chart" "${args[@]}" --set nats.existingSecret=managed-nats --show-only templates/backend-deployment.yaml)"
grep -A5 'name: NATS_SERVERS' <<<"$default_key" | grep -q 'key: "servers"'

if helm template test "$chart" "${args[@]}" --set nats.servers=nats://nats:4222 --set nats.existingSecret=managed-nats >/dev/null 2>&1; then
  echo 'nats.servers and nats.existingSecret must not both be set' >&2
  exit 1
fi
if helm template test "$chart" "${args[@]}" --set nats.existingSecret=managed-nats --set nats.existingSecretKey= >/dev/null 2>&1; then
  echo 'nats.existingSecretKey must not be empty' >&2
  exit 1
fi
if helm template test "$chart" "${args[@]}" --set nats.existingSecret=test-benemetrics-secrets >/dev/null 2>&1; then
  echo 'nats.existingSecret must not refer to the chart-managed Secret' >&2
  exit 1
fi

direct="$(helm template test "$chart" "${args[@]}" --set nats.servers=nats://nats:4222 --show-only templates/backend-deployment.yaml)"
grep -A2 'name: NATS_SERVERS' <<<"$direct" | grep -q 'value: "nats://nats:4222"'
bundled="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --show-only templates/backend-deployment.yaml)"
grep -A2 'name: NATS_SERVERS' <<<"$bundled" | grep -q 'value: "nats://test-benemetrics-nats:4222"'
