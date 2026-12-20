#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
args=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)
rendered="$(helm template test "$chart" "${args[@]}" --show-only templates/dependencies/clickhouse.yaml)"

grep -q '<settings>max_buckets_in_map = 16</settings>' <<<"$rendered"
grep -q 'mountPath: /etc/clickhouse-server/config.d/benemetrics.xml' <<<"$rendered"
grep -q 'subPath: benemetrics.xml' <<<"$rendered"
checksum="$(sha256sum "$chart/files/clickhouse.xml")"
grep -q "checksum/config: ${checksum%% *}" <<<"$rendered"

external="$(helm template test "$chart" "${args[@]}" --set dependencies.clickhouse.enabled=false --set clickhouse.host=managed-clickhouse)"
if grep -q 'benemetrics.xml' <<<"$external"; then exit 1; fi

for pod in templates/backend-deployment.yaml templates/consumer-deployment.yaml; do
  grep -A1 'name: INGEST_THROUGHPUT' <<<"$(helm template test "$chart" "${args[@]}" --show-only "$pod")" | grep -q 'value: "low"'
  grep -A1 'name: INGEST_THROUGHPUT' <<<"$(helm template test "$chart" "${args[@]}" --set config.ingestThroughput=high --show-only "$pod")" | grep -q 'value: "high"'
done
