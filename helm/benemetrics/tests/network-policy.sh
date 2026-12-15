#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)
policies="$(helm template test "$chart" "${base[@]}" --show-only templates/networkpolicy.yaml)"

fail() {
  echo "$1" >&2
  exit 1
}

policy() {
  awk -v name="test-benemetrics-$1" 'BEGIN { RS = "---\n" } $0 ~ "name: " name "\n" { print }' <<<"$policies"
}

selected() {
  awk '/^  podSelector:/ { found = 1 } found && /app.kubernetes.io\/component:/ { print $2; exit }'
}
policies_list=()
for store in postgres clickhouse nats valkey objectstorage; do
  policies_list+=("$(policy "$store")")
done

for store in postgres clickhouse nats valkey objectstorage; do
  document="$(policy "$store")"
  test -n "$document" || fail "$store has no NetworkPolicy"
  test "$(selected <<<"$document")" = "$store" || fail "$store policy must select the $store pods"
  grep -q 'policyTypes:' <<<"$document" || fail "$store policy must declare its types"
  grep -q -- '- Ingress' <<<"$document" || fail "$store policy must restrict ingress"
  if grep -q -- '- Egress' <<<"$document"; then
    fail "$store policy must not restrict egress"
  fi
  for client in backend consumer; do
    grep -q "app.kubernetes.io/component: $client" <<<"$document" || fail "$store must accept the $client"
  done
done

grep -q 'port: 5432' <<<"$(policy postgres)" || fail 'postgres port'
grep -q 'port: 8123' <<<"$(policy clickhouse)" || fail 'clickhouse HTTP port'
grep -q 'port: 9000' <<<"$(policy clickhouse)" || fail 'clickhouse native port'
grep -q 'port: 4222' <<<"$(policy nats)" || fail 'nats port'
grep -q 'port: 6379' <<<"$(policy valkey)" || fail 'valkey port'
grep -q 'port: 9000' <<<"$(policy objectstorage)" || fail 'object store S3 port'

grep -q 'app.kubernetes.io/component: clickhouse' <<<"$(policy nats)" || fail 'nats must accept clickhouse'
if grep -q 'app.kubernetes.io/component: clickhouse' <<<"$(policy valkey)"; then
  fail 'valkey must not accept clickhouse'
fi

for document in "${policies_list[@]}"; do
  case "$(selected <<<"$document")" in
    backend | consumer) fail 'the API and the consumer must stay reachable' ;;
  esac
done

extra="$(helm template test "$chart" "${base[@]}" --set 'networkPolicy.allowFrom.objectStorage[0].namespaceSelector.matchLabels.name=ingress-nginx' --set 'networkPolicy.allowFrom.postgres[0].podSelector.matchLabels.app=exporter' --show-only templates/networkpolicy.yaml)"
extra_policy() {
  awk -v name="test-benemetrics-$1" 'BEGIN { RS = "---\n" } $0 ~ "name: " name "\n" { print }' <<<"$extra"
}
extra_policy objectstorage | grep -q 'name: ingress-nginx' || fail 'extra peers must reach the object store'
extra_policy postgres | grep -q 'app: exporter' || fail 'extra peers must reach postgres'
for other in objectstorage valkey clickhouse nats; do
  if extra_policy "$other" | grep -q 'app: exporter'; then
    fail "peers allowed to reach postgres must not reach $other"
  fi
done
for other in postgres valkey clickhouse nats; do
  if extra_policy "$other" | grep -q 'ingress-nginx'; then
    fail "peers allowed to reach the object store must not reach $other"
  fi
done

external="$(helm template test "$chart" "${base[@]}" --set dependencies.valkey.enabled=false --set valkey.url=redis://cache:6379 --show-only templates/networkpolicy.yaml)"
if grep -q 'name: test-benemetrics-valkey$' <<<"$external"; then
  fail 'an external Valkey must have no policy'
fi
if helm template test "$chart" "${base[@]}" --set networkPolicy.enabled=false --show-only templates/networkpolicy.yaml >/dev/null 2>&1; then
  fail 'a disabled NetworkPolicy must render nothing'
fi
