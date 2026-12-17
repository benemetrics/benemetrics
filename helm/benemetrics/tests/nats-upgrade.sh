#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
cp -R "$chart" "$tmp_dir/chart"

for scenario in stored legacy missing rotate foreign; do
  cp "$chart/templates/_helpers.tpl" "$tmp_dir/chart/templates/_helpers.tpl"
  cp "$chart/templates/backend-deployment.yaml" "$tmp_dir/chart/templates/backend-deployment.yaml"
  SCENARIO="$scenario" CHART="$tmp_dir/chart" python3 - <<'PY'
import os
from pathlib import Path

path = Path(os.environ["CHART"]) / "templates/_helpers.tpl"
source = path.read_text()
secret = 'lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .) | default dict'
deployment = 'lookup "apps/v1" "Deployment" .Release.Namespace (printf "%s-backend" (include "benemetrics.fullname" .)) | default dict'
scenario = os.environ["SCENARIO"]
secret_value = '(dict "data" (dict "clickhouse-nats-password" "c3RvcmVkLXBhc3N3b3Jk"))' if scenario in ("stored", "rotate") else 'dict'
env = {
    "legacy": '(dict "name" "CLICKHOUSE_NATS_PASSWORD" "value" "legacy-password")',
    "foreign": '(dict "name" "CLICKHOUSE_NATS_PASSWORD" "valueFrom" (dict "configMapKeyRef" (dict "name" "other" "key" "password")))',
}
deployment_value = f'(dict "spec" (dict "template" (dict "spec" (dict "containers" (list (dict "name" "backend" "env" (list {env[scenario]})))))))' if scenario in env else 'dict'
assert source.count(secret) == 2 and source.count(deployment) == 1
path.write_text(source.replace(secret, secret_value, 1).replace(deployment, deployment_value))
path = Path(os.environ["CHART"]) / "templates/backend-deployment.yaml"
source = path.read_text()
assert source.count(secret) == 1 and source.count(deployment) == 0
path.write_text(source.replace(secret, secret_value))
PY
  if [[ "$scenario" == missing ]]; then
    if helm template test "$tmp_dir/chart" --is-upgrade --set encryption.key=existing-key --set nats.auth.password=existing-app-password --set clickhouse.password=existing-clickhouse-password --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set objectStorage.accessKeyId=existing-access --set objectStorage.secretAccessKey=existing-secret >/dev/null 2>&1; then
      echo 'Upgrade without the old password must fail' >&2
      exit 1
    fi
  elif [[ "$scenario" == foreign ]]; then
    helm template test "$tmp_dir/chart" --is-upgrade --set encryption.key=existing-key --set nats.auth.password=existing-app-password --set clickhouse.password=existing-clickhouse-password --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set objectStorage.accessKeyId=existing-access --set objectStorage.secretAccessKey=existing-secret --set clickhouse.natsPassword=explicit-password --show-only templates/backend-deployment.yaml >/dev/null
  elif [[ "$scenario" == rotate ]]; then
    rendered="$(helm template test "$tmp_dir/chart" --is-upgrade --set encryption.key=existing-key --set nats.auth.password=existing-app-password --set clickhouse.password=existing-clickhouse-password --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set objectStorage.accessKeyId=existing-access --set objectStorage.secretAccessKey=existing-secret --set clickhouse.natsPassword=rotated-password --show-only templates/backend-deployment.yaml)"
    grep -q 'type: Recreate' <<<"$rendered"
  else
    rendered="$(helm template test "$tmp_dir/chart" --is-upgrade --set encryption.key=existing-key --set nats.auth.password=existing-app-password --set clickhouse.password=existing-clickhouse-password --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set objectStorage.accessKeyId=existing-access --set objectStorage.secretAccessKey=existing-secret)"
    expected="$scenario-password"
    grep -q "clickhouse-nats-password: \"$expected\"" <<<"$rendered"
    ! grep -q 'type: Recreate' <<<"$rendered"
  fi
done
