#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)
key="MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="

fail() {
  echo "$1" >&2
  exit 1
}

for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${base[@]}" --show-only "templates/$deployment-deployment.yaml")"
  if grep -q 'name: SECRETS_ENCRYPTION_KEY' <<<"$pod"; then fail "$deployment must not receive a key that is not set"; fi
done

rendered="$(helm template test "$chart" "${base[@]}" --set encryption.key="$key")"
grep -q "encryption-key: \"$key\"" <<<"$rendered" || fail 'The chart Secret must carry the key'
for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${base[@]}" --set encryption.key="$key" --show-only "templates/$deployment-deployment.yaml")"
  grep -A5 'name: SECRETS_ENCRYPTION_KEY$' <<<"$pod" | grep -q 'name: test-benemetrics-secrets' || fail "$deployment must read the key from the chart Secret"
  grep -A5 'name: SECRETS_ENCRYPTION_KEY$' <<<"$pod" | grep -q 'key: encryption-key' || fail "$deployment must read the key from the chart Secret"
  if grep -Fq "$key" <<<"$pod"; then fail "$deployment must not carry the key in its manifest"; fi
done

existing="$(helm template test "$chart" "${base[@]}" --set encryption.existingSecret=my-key --set encryption.existingSecretKey=value)"
if grep -q 'encryption-key:' <<<"$existing"; then fail 'The chart Secret must not carry a key held in an existing Secret'; fi
for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${base[@]}" --set encryption.existingSecret=my-key --set encryption.existingSecretKey=value --show-only "templates/$deployment-deployment.yaml")"
  grep -A5 'name: SECRETS_ENCRYPTION_KEY$' <<<"$pod" | grep -q 'name: "my-key"' || fail "$deployment must read the key from the existing Secret"
  grep -A5 'name: SECRETS_ENCRYPTION_KEY$' <<<"$pod" | grep -q 'key: "value"' || fail "$deployment must read the key from the existing Secret"
done

if helm template test "$chart" "${base[@]}" --set encryption.key="$key" --set encryption.existingSecret=my-key >/dev/null 2>&1; then
  fail 'encryption.key and encryption.existingSecret must not both be set'
fi
if helm template test "$chart" "${base[@]}" --set encryption.existingSecret=test-benemetrics-secrets >/dev/null 2>&1; then
  fail 'encryption.existingSecret must differ from the chart-managed Secret'
fi
