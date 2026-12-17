#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
cp -R "$chart" "$tmp_dir/chart"

fail() {
  echo "$1" >&2
  exit 1
}

base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)
managed=(--set dependencies.valkey.existingSecret=cache-pw-v1 --set dependencies.valkey.existingSecretKey=token)

for template in templates/dependencies/valkey.yaml templates/backend-deployment.yaml templates/consumer-deployment.yaml; do
  pod="$(helm template test "$chart" "${base[@]}" "${managed[@]}" --show-only "$template")"
  for variable in VALKEY_PASSWORD $(if [ "$template" = templates/dependencies/valkey.yaml ]; then echo REDISCLI_AUTH; fi); do
    reference="$(grep -A5 "name: $variable" <<<"$pod")"
    grep -q 'name: "cache-pw-v1"' <<<"$reference" || fail "$template $variable must read the named Secret"
    grep -q 'key: "token"' <<<"$reference" || fail "$template $variable must read the configured key"
  done
done
secret="$(helm template test "$chart" "${base[@]}" "${managed[@]}" --show-only templates/secret.yaml)"
if grep -q '^  valkey-password:' <<<"$secret"; then fail 'The chart Secret must not carry the Valkey password'; fi

valkey_one="$(helm template test "$chart" "${base[@]}" "${managed[@]}" --show-only templates/dependencies/valkey.yaml)"
valkey_two="$(helm template test "$chart" "${base[@]}" "${managed[@]}" --show-only templates/dependencies/valkey.yaml)"
[ "$valkey_one" = "$valkey_two" ] || fail 'The Valkey StatefulSet must not change between renders'

default_key="$(helm template test "$chart" "${base[@]}" --set dependencies.valkey.existingSecret=cache-pw-v1 --show-only templates/backend-deployment.yaml)"
grep -A5 'name: VALKEY_PASSWORD' <<<"$default_key" | grep -q 'key: "password"' || fail 'The default key must be password'

for flag in 'dependencies.valkey.existingSecretKey=' 'dependencies.valkey.existingSecret=test-benemetrics-secrets'; do
  if helm template test "$chart" "${base[@]}" "${managed[@]}" --set "$flag" >/dev/null 2>&1; then
    fail "Expected invalid setting to fail: $flag"
  fi
done

render() {
  cp "$chart/templates/secret.yaml" "$tmp_dir/chart/templates/secret.yaml"
  SECRET="$1" CHART="$tmp_dir/chart" python3 - <<'PY'
import os
from pathlib import Path

path = Path(os.environ["CHART"]) / "templates/secret.yaml"
source = path.read_text()
lookup = 'lookup "v1" "Secret" .Release.Namespace .Values.dependencies.valkey.existingSecret'
assert source.count(lookup) == 1
secrets = {
    "mutable": '(dict "data" (dict "token" "eA=="))',
    "immutable": '(dict "immutable" true "data" (dict "token" "eA=="))',
    "other-key": '(dict "immutable" true "data" (dict "other" "eA=="))',
    "at-sign": '(dict "immutable" true "data" (dict "token" "YUBi"))',
    "quote": '(dict "immutable" true "data" (dict "token" "YSJi"))',
}
path.write_text(source.replace(lookup, secrets[os.environ["SECRET"]]))
PY
  helm template test "$tmp_dir/chart" "${base[@]}" "${managed[@]}" --show-only templates/secret.yaml
}

render immutable >/dev/null || fail 'An immutable Secret with the key must be accepted'
if render mutable >/dev/null 2>&1; then fail 'A mutable Secret must be refused'; fi
if render other-key >/dev/null 2>&1; then fail 'A Secret without the key must be refused'; fi
for password in at-sign quote; do
  if render "$password" >/dev/null 2>&1; then fail "A password that is not URL-safe must be refused: $password"; fi
done
