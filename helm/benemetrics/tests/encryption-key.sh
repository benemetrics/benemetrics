#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)
key="MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="

fail() {
  echo "$1" >&2
  exit 1
}

# Every other credential is managed, so an upgrade has nothing else to recover.
others=(
  --set dependencies.postgres.existingSecret=pg-v1
  --set dependencies.valkey.existingSecret=cache-v1
  --set clickhouse.existingSecret=ch-v1
  --set nats.auth.existingSecret=nats-v1
  --set clickhouse.natsExistingSecret=ch-nats-v1
  --set objectStorage.existingSecret=s3-v1
)

pod() { helm template test "$chart" "${base[@]}" "${@:2}" --show-only "templates/$1-deployment.yaml"; }

generated="$(helm template test "$chart" "${base[@]}")"
secret="$(printf '%s\n' "$generated" | sed -n '/^kind: Secret/,/^---/p')"
value="$(sed -n 's/^  encryption-key: "\(.*\)"$/\1/p' <<<"$secret")"
test -n "$value" || fail 'The chart must generate a key when none is set'
test "$(printf '%s' "$value" | base64 -d | wc -c)" -eq 32 || fail 'The generated key must be 32 bytes, base64 encoded'
for deployment in backend consumer; do
  grep -A5 'name: SECRETS_ENCRYPTION_KEY$' <<<"$(pod $deployment)" | grep -q 'key: encryption-key' || fail "$deployment must read the key from the chart Secret"
done

if helm template test "$chart" "${base[@]}" "${others[@]}" --is-upgrade >/dev/null 2>&1; then
  fail 'An upgrade that cannot read the stored key must not generate a new one'
fi
helm template test "$chart" "${base[@]}" "${others[@]}" --is-upgrade --set encryption.key="$key" >/dev/null || fail 'An upgrade with the key set must render'

rendered="$(helm template test "$chart" "${base[@]}" --set encryption.key="$key")"
grep -q "encryption-key: \"$key\"" <<<"$rendered" || fail 'The chart Secret must carry the key that is set'
for deployment in backend consumer; do
  grep -A5 'name: SECRETS_ENCRYPTION_KEY$' <<<"$(pod $deployment --set encryption.key="$key")" | grep -q 'key: encryption-key' || fail "$deployment must read the key from the chart Secret"
  if grep -Fq "$key" <<<"$(pod $deployment --set encryption.key="$key")"; then fail "$deployment must not carry the key in its manifest"; fi
done

managed=(--set encryption.existingSecret=my-key --set encryption.existingSecretKey=value)
if grep -q 'encryption-key:' <<<"$(helm template test "$chart" "${base[@]}" "${managed[@]}")"; then
  fail 'The chart Secret must not carry a key held in an existing Secret'
fi
for deployment in backend consumer; do
  grep -A5 'name: SECRETS_ENCRYPTION_KEY$' <<<"$(pod $deployment "${managed[@]}")" | grep -q 'name: "my-key"' || fail "$deployment must read the key from the existing Secret"
  grep -A5 'name: SECRETS_ENCRYPTION_KEY$' <<<"$(pod $deployment "${managed[@]}")" | grep -q 'key: "value"' || fail "$deployment must read the key from the existing Secret"
done
helm template test "$chart" "${base[@]}" "${others[@]}" --is-upgrade "${managed[@]}" >/dev/null || fail 'An upgrade with an existing Secret must render'

if helm template test "$chart" "${base[@]}" --set encryption.key="$key" --set encryption.existingSecret=my-key >/dev/null 2>&1; then
  fail 'encryption.key and encryption.existingSecret must not both be set'
fi
if helm template test "$chart" "${base[@]}" --set encryption.existingSecret=test-benemetrics-secrets >/dev/null 2>&1; then
  fail 'encryption.existingSecret must differ from the chart-managed Secret'
fi
