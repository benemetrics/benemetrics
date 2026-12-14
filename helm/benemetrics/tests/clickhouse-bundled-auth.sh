#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
args=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

rendered="$(helm template test "$chart" "${args[@]}")"
secret="$(printf '%s\n' "$rendered" | sed -n '/^kind: Secret/,/^---/p')"
password="$(sed -n 's/^  clickhouse-password: "\([^"]*\)"/\1/p' <<<"$secret")"
test "${#password}" -ge 24
test "$(grep -Fc "$password" <<<"$rendered")" -eq 1
server="$(helm template test "$chart" "${args[@]}" --show-only templates/dependencies/clickhouse.yaml)"
grep -A6 'name: CLICKHOUSE_PASSWORD' <<<"$server" | grep -q 'key: "clickhouse-password"'
grep -A2 'name: CLICKHOUSE_USER' <<<"$server" | grep -q 'value: "default"'
! grep -q 'name: CLICKHOUSE_SKIP_USER_SETUP' <<<"$server"

external="$(helm template test "$chart" "${args[@]}" --set clickhouse.existingSecret=managed-clickhouse --set clickhouse.existingSecretKey=credential --show-only templates/dependencies/clickhouse.yaml)"
grep -A6 'name: CLICKHOUSE_PASSWORD' <<<"$external" | grep -q 'name: "managed-clickhouse"'
grep -A6 'name: CLICKHOUSE_PASSWORD' <<<"$external" | grep -q 'key: "credential"'

custom="$(helm template test "$chart" "${args[@]}" --set clickhouse.user=service --set clickhouse.password=custom-password --show-only templates/secret.yaml)"
grep -q 'clickhouse-password: "custom-password"' <<<"$custom"
