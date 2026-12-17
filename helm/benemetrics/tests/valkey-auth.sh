#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

rendered="$(helm template test "$chart" "${base[@]}")"
secret="$(printf '%s\n' "$rendered" | sed -n '/^kind: Secret/,/^---/p')"
grep -q '^  valkey-password: "[A-Za-z0-9]\{32\}"' <<<"$secret" || fail 'The chart Secret must carry a generated Valkey password'
valkey="$(helm template test "$chart" "${base[@]}" --show-only templates/dependencies/valkey.yaml)"
grep -q 'requirepass "\$VALKEY_PASSWORD"' <<<"$valkey" || fail 'Valkey must require a password'
grep -q 'exec valkey-server -' <<<"$valkey" || fail 'Valkey must read its configuration from stdin'
if grep -q -- '--requirepass' <<<"$valkey"; then fail 'The password must not be an argument'; fi
grep -A5 'name: VALKEY_PASSWORD' <<<"$valkey" | grep -q 'key: "\?valkey-password"\?' || fail 'Valkey must read its password from the chart Secret'
grep -q 'name: REDISCLI_AUTH' <<<"$valkey" || fail 'The probes must authenticate'
if grep -q 'command: \["valkey-cli", "ping"\]' <<<"$valkey"; then
  fail 'A probe must not ping without a password'
fi

for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${base[@]}" --show-only "templates/$deployment-deployment.yaml")"
  grep -A5 'name: VALKEY_PASSWORD' <<<"$pod" | grep -q 'key: "\?valkey-password"\?' || fail "$deployment must read the Valkey password from the Secret"
  grep -q 'value: "redis://:$(VALKEY_PASSWORD)@test-benemetrics-valkey:6379"' <<<"$pod" || fail "$deployment must build the Valkey URL from the password"
  password_line="$(grep -n 'name: VALKEY_PASSWORD' <<<"$pod" | head -1 | cut -d: -f1)"
  url_line="$(grep -n 'name: REDIS_URL' <<<"$pod" | head -1 | cut -d: -f1)"
  test "$password_line" -lt "$url_line" || fail "$deployment must define VALKEY_PASSWORD before REDIS_URL"
done

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
cp -R "$chart" "$tmp_dir/chart"
python3 - "$tmp_dir/chart/templates/_helpers.tpl" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
source = path.read_text()
lookup = '(lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .))'
assert source.count(lookup) >= 1
stored = '(dict "data" (dict "valkey-password" "c3RvcmVkLXZhbGtleQ=="))'
path.write_text(source.replace(lookup, stored))
PY
kept="$(helm template test "$tmp_dir/chart" --is-upgrade --set encryption.key=existing-key "${base[@]}" --set nats.auth.password=a --set clickhouse.natsPassword=b --set clickhouse.password=c --set objectStorage.accessKeyId=d --set objectStorage.secretAccessKey=e --show-only templates/secret.yaml)"
grep -q 'valkey-password: "stored-valkey"' <<<"$kept" || fail 'An existing Valkey password must be kept on upgrade'

external="$(helm template test "$chart" "${base[@]}" --set dependencies.valkey.enabled=false --set valkey.url=redis://cache.example.com:6379 --show-only templates/backend-deployment.yaml)"
grep -q 'value: "redis://cache.example.com:6379"' <<<"$external" || fail 'The external URL must be used as given'
if grep -q 'name: VALKEY_PASSWORD' <<<"$external"; then
  fail 'An external Valkey must not receive the bundled password'
fi

for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${base[@]}" --set dependencies.valkey.enabled=false --set valkey.existingSecret=managed-cache --set valkey.existingSecretKey=dsn --show-only "templates/$deployment-deployment.yaml")"
  reference="$(grep -A5 'name: REDIS_URL' <<<"$pod")"
  grep -q 'name: "managed-cache"' <<<"$reference" || fail "$deployment must read the Valkey URL from the existing Secret"
  grep -q 'key: "dsn"' <<<"$reference" || fail "$deployment must read the configured Secret key"
done
default_key="$(helm template test "$chart" "${base[@]}" --set dependencies.valkey.enabled=false --set valkey.existingSecret=managed-cache --show-only templates/backend-deployment.yaml)"
grep -A5 'name: REDIS_URL' <<<"$default_key" | grep -q 'key: "url"' || fail 'The default Secret key must be url'

for flag in 'valkey.url=redis://other:6379' 'valkey.existingSecretKey=' 'valkey.existingSecret=test-benemetrics-secrets'; do
  if helm template test "$chart" "${base[@]}" --set dependencies.valkey.enabled=false --set valkey.existingSecret=managed-cache --set "$flag" >/dev/null 2>&1; then
    fail "Expected invalid setting to fail: $flag"
  fi
done
