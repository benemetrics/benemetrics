#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
args=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set nats.auth.existingSecret=managed-nats-auth --set nats.auth.existingSecretKey=token)

for template in templates/dependencies/nats.yaml templates/backend-deployment.yaml templates/consumer-deployment.yaml; do
  pod="$(helm template test "$chart" "${args[@]}" --show-only "$template")"
  reference="$(grep -A5 'name: NATS_AUTH_PASSWORD' <<<"$pod")"
  grep -q 'name: "managed-nats-auth"' <<<"$reference"
  grep -q 'key: "token"' <<<"$reference"
done
rendered="$(helm template test "$chart" "${args[@]}")"
secret="$(printf '%s\n' "$rendered" | sed -n '/^kind: Secret/,/^---/p')"
! grep -q '^  nats-auth-password:' <<<"$secret"

default_key="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set nats.auth.existingSecret=managed-nats-auth --show-only templates/backend-deployment.yaml)"
grep -A5 'name: NATS_AUTH_PASSWORD' <<<"$default_key" | grep -q 'key: "password"'

for flag in 'nats.auth.password=conflict' 'nats.auth.existingSecretKey=' 'nats.auth.existingSecret=test-benemetrics-secrets'; do
  if helm template test "$chart" "${args[@]}" --set "$flag" >/dev/null 2>&1; then
    echo "Expected invalid setting to fail: $flag" >&2
    exit 1
  fi
done

if helm template test "$chart" --is-upgrade --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set clickhouse.password=existing-clickhouse --set clickhouse.natsPassword=existing-internal --set objectStorage.accessKeyId=existing-access --set objectStorage.secretAccessKey=existing-secret >/dev/null 2>&1; then
  echo 'Upgrade must not generate a replacement NATS password when its Secret is unavailable' >&2
  exit 1
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
cp -R "$chart" "$tmp_dir/chart"

simulate() {
  cp "$chart/templates/secret.yaml" "$tmp_dir/chart/templates/secret.yaml"
  SECRET="$1" CHART="$tmp_dir/chart" python3 - <<'PY'
import os
from pathlib import Path

path = Path(os.environ["CHART"]) / "templates/secret.yaml"
source = path.read_text()
lookup = 'lookup "v1" "Secret" .Release.Namespace .Values.nats.auth.existingSecret'
assert source.count(lookup) == 1
secrets = {
    "mutable": '(dict "data" (dict "token" "eA=="))',
    "immutable": '(dict "immutable" true "data" (dict "token" "eA=="))',
    "other-key": '(dict "immutable" true "data" (dict "other" "eA=="))',
}
path.write_text(source.replace(lookup, secrets[os.environ["SECRET"]]))
PY
  helm template test "$tmp_dir/chart" "${args[@]}" --show-only templates/secret.yaml
}

simulate immutable >/dev/null
if simulate mutable >/dev/null 2>&1; then echo 'A mutable Secret must be refused' >&2; exit 1; fi
if simulate other-key >/dev/null 2>&1; then echo 'A Secret without the key must be refused' >&2; exit 1; fi
