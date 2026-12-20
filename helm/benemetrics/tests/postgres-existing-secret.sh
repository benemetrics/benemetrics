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
managed=(--set dependencies.postgres.existingSecret=pg-pw-v1 --set dependencies.postgres.existingSecretKey=token)

postgres="$(helm template test "$chart" "${base[@]}" "${managed[@]}" --show-only templates/dependencies/postgres.yaml)"
reference="$(grep -A5 'name: POSTGRES_PASSWORD' <<<"$postgres")"
grep -q 'name: "pg-pw-v1"' <<<"$reference" || fail 'Postgres must read the named Secret'
grep -q 'key: "token"' <<<"$reference" || fail 'Postgres must read the configured key'
secret="$(helm template test "$chart" "${base[@]}" "${managed[@]}" --show-only templates/secret.yaml)"
for key in postgres-password database-url; do
  if grep -q "^  $key:" <<<"$secret"; then fail "The chart Secret must not carry $key"; fi
done

for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${base[@]}" "${managed[@]}" --show-only "templates/$deployment-deployment.yaml")"
  reference="$(grep -A5 'name: DATABASE_PASSWORD' <<<"$pod")"
  grep -q 'name: "pg-pw-v1"' <<<"$reference" || fail "$deployment must read the password from the named Secret"
  grep -q 'key: "token"' <<<"$reference" || fail "$deployment must read the configured key"
  grep -q 'value: "postgres://benemetrics:$(DATABASE_PASSWORD)@test-benemetrics-postgres:5432/benemetrics"' <<<"$pod" || fail "$deployment must build the URL from the password"
  password_line="$(grep -n 'name: DATABASE_PASSWORD' <<<"$pod" | head -1 | cut -d: -f1)"
  url_line="$(grep -n 'name: DATABASE_URL' <<<"$pod" | head -1 | cut -d: -f1)"
  test "$password_line" -lt "$url_line" || fail "$deployment must define DATABASE_PASSWORD before DATABASE_URL"
done
ssl="$(helm template test "$chart" "${base[@]}" "${managed[@]}" --set database.sslMode=require --show-only templates/backend-deployment.yaml)"
grep -q 'benemetrics?sslmode=require"' <<<"$ssl" || fail 'The URL must carry the SSL mode'

render() { helm template test "$chart" "${base[@]}" "${managed[@]}" --set encryption.key=k --set clickhouse.password=ch --set nats.auth.password=app --set clickhouse.natsPassword=chnats --set objectStorage.accessKeyId=a --set objectStorage.secretAccessKey=b --set dependencies.valkey.existingSecret=cache-pw-v1 --show-only "$1"; }
for template in templates/dependencies/postgres.yaml templates/backend-deployment.yaml templates/secret.yaml; do
  [ "$(render "$template")" = "$(render "$template")" ] || fail "$template must not change between renders"
done

default_key="$(helm template test "$chart" "${base[@]}" --set dependencies.postgres.existingSecret=pg-pw-v1 --show-only templates/backend-deployment.yaml)"
grep -A5 'name: DATABASE_PASSWORD' <<<"$default_key" | grep -q 'key: "password"' || fail 'The default key must be password'

default="$(helm template test "$chart" "${base[@]}" --show-only templates/backend-deployment.yaml)"
if grep -q 'name: DATABASE_PASSWORD' <<<"$default"; then fail 'The default render must not define DATABASE_PASSWORD'; fi
grep -A5 'name: DATABASE_URL' <<<"$default" | grep -q 'key: "database-url"' || fail 'The default URL must come from the chart Secret'

for flag in 'dependencies.postgres.existingSecretKey=' 'dependencies.postgres.existingSecret=test-benemetrics-secrets' 'database.password=conflict' 'database.url=postgres://elsewhere/db' 'database.existingSecret=managed-url'; do
  if helm template test "$chart" "${base[@]}" "${managed[@]}" --set "$flag" >/dev/null 2>&1; then
    fail "Expected invalid setting to fail: $flag"
  fi
done

simulate() {
  cp "$chart/templates/secret.yaml" "$tmp_dir/chart/templates/secret.yaml"
  SECRET="$1" CHART="$tmp_dir/chart" python3 - <<'PY'
import os
from pathlib import Path

path = Path(os.environ["CHART"]) / "templates/secret.yaml"
source = path.read_text()
lookup = 'lookup "v1" "Secret" .Release.Namespace .Values.dependencies.postgres.existingSecret'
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

simulate immutable >/dev/null || fail 'An immutable Secret with the key must be accepted'
if simulate mutable >/dev/null 2>&1; then fail 'A mutable Secret must be refused'; fi
if simulate other-key >/dev/null 2>&1; then fail 'A Secret without the key must be refused'; fi
for password in at-sign quote; do
  if simulate "$password" >/dev/null 2>&1; then fail "A password that is not URL-safe must be refused: $password"; fi
done
