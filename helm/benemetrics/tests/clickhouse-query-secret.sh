#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)
rendered="$(helm template test "$chart" "${base[@]}")"
secret="$(printf '%s\n' "$rendered" | sed -n '/^kind: Secret/,/^---/p')"

password="$(sed -n 's/^  clickhouse-query-password: "\([^"]*\)"/\1/p' <<<"$secret")"
test "${#password}" -ge 32
test "$password" != 'benemetrics-dev-query-pass'

for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${base[@]}" --show-only "templates/$deployment-deployment.yaml")"
  grep -q 'name: CLICKHOUSE_QUERY_PASSWORD' <<<"$pod"
  grep -q 'key: clickhouse-query-password' <<<"$pod"
  ! grep -Fq "$password" <<<"$pod"
done

configured="$(helm template test "$chart" "${base[@]}" --set clickhouse.queryPassword=explicit-password)"
grep -q 'clickhouse-query-password: "explicit-password"' <<<"$configured"

clickhouse="$(helm template test "$chart" "${base[@]}" --show-only templates/dependencies/clickhouse.yaml)"
grep -q 'name: CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT' <<<"$clickhouse"
