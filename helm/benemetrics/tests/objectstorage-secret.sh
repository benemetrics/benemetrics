#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
rendered="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test)"
secret="$(printf '%s\n' "$rendered" | sed -n '/^kind: Secret/,/^---/p')"
access="$(sed -n 's/^  object-storage-access-key-id: "\([^"]*\)"/\1/p' <<<"$secret")"
key="$(sed -n 's/^  object-storage-secret-access-key: "\([^"]*\)"/\1/p' <<<"$secret")"
test "${#access}" -ge 16
test "${#key}" -ge 32
test "$access" != rustfsadmin
test "$key" != rustfsadmin
test "$access" != "$key"
test "$(grep -Fc "$access" <<<"$rendered")" -eq 1
test "$(grep -Fc "$key" <<<"$rendered")" -eq 1
for template in templates/dependencies/objectstorage.yaml templates/backend-deployment.yaml templates/consumer-deployment.yaml templates/hooks/bucket-init.yaml; do
  pod="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --show-only "$template")"
  grep -q 'name: test-benemetrics-secrets' <<<"$pod"
  grep -q 'key: object-storage-access-key-id' <<<"$pod"
  grep -q 'key: object-storage-secret-access-key' <<<"$pod"
done

if helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set dependencies.objectStorage.enabled=false --set objectStorage.endpoint=http://s3:9000 >/dev/null 2>&1; then
  echo 'External object storage must require credentials' >&2
  exit 1
fi
external="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set dependencies.objectStorage.enabled=false --set objectStorage.endpoint=http://s3:9000 --set objectStorage.accessKeyId=external-access --set objectStorage.secretAccessKey=external-secret)"
grep -q 'object-storage-access-key-id: "external-access"' <<<"$external"
grep -q 'object-storage-secret-access-key: "external-secret"' <<<"$external"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
cp -R "$chart" "$tmp_dir/chart"
CHART="$tmp_dir/chart" python3 - <<'PY'
import os
from pathlib import Path

path = Path(os.environ["CHART"]) / "templates/_helpers.tpl"
source = path.read_text()
start = source.index('{{- define "benemetrics.objectStorageAccessKeyId"')
end = source.index('{{/*\nThe service names', start)
part = source[start:end]
lookup = '(lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .))'
replacement = '(dict "data" (dict "object-storage-access-key-id" "cnVzdGZzYWRtaW4=" "object-storage-secret-access-key" "cnVzdGZzYWRtaW4="))'
assert part.count(lookup) == 2
path.write_text(source[:start] + part.replace(lookup, replacement) + source[end:])
PY
upgrade="$(helm template test "$tmp_dir/chart" --is-upgrade --set encryption.key=existing-key --set nats.auth.password=existing-app-password --set clickhouse.password=existing-clickhouse-password --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set clickhouse.natsPassword=existing-password)"
grep -q 'object-storage-access-key-id: "rustfsadmin"' <<<"$upgrade"
grep -q 'object-storage-secret-access-key: "rustfsadmin"' <<<"$upgrade"

if helm template test "$chart" --is-upgrade --set encryption.key=existing-key --set nats.auth.password=existing-app-password --set clickhouse.password=existing-clickhouse-password --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set clickhouse.natsPassword=existing-password >/dev/null 2>&1; then
  echo 'Upgrade must not generate replacement object storage credentials if the Secret is unavailable' >&2
  exit 1
fi
