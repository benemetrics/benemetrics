#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

for template in templates/backend-deployment.yaml templates/consumer-deployment.yaml templates/dependencies/postgres.yaml templates/dependencies/clickhouse.yaml templates/dependencies/nats.yaml templates/dependencies/valkey.yaml templates/dependencies/objectstorage.yaml templates/hooks/bucket-init.yaml templates/tests/test-connection.yaml; do
  rendered="$(helm template test "$chart" "${base[@]}" --set 'imagePullSecrets[0].name=regcred' --show-only "$template")"
  pods="$(grep -c '^ *containers:' <<<"$rendered" || true)"
  test "$(grep -c '^ *imagePullSecrets:' <<<"$rendered" || true)" -eq "$pods" || fail "$template: every pod must use the pull secrets"
  grep -q 'name: regcred' <<<"$rendered" || fail "$template: the pull secret must be named"
  without="$(helm template test "$chart" "${base[@]}" --show-only "$template")"
  if grep -q 'imagePullSecrets' <<<"$without"; then fail "$template: no pull secrets without a setting"; fi
done
