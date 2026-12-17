#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
cp -R "$chart" "$tmp_dir/chart"

base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set clickhouse.password=ch --set objectStorage.accessKeyId=access --set objectStorage.secretAccessKey=secret --set nats.auth.password=app)
external=(--set clickhouse.natsExistingSecret=ch-nats-v1 --set clickhouse.natsExistingSecretKey=token)

for template in templates/backend-deployment.yaml templates/consumer-deployment.yaml templates/dependencies/nats.yaml; do
  pod="$(helm template test "$chart" "${base[@]}" "${external[@]}" --show-only "$template")"
  reference="$(grep -A5 'name: CLICKHOUSE_NATS_PASSWORD' <<<"$pod")"
  grep -q 'name: "ch-nats-v1"' <<<"$reference"
  grep -q 'key: "token"' <<<"$reference"
done
secret="$(helm template test "$chart" "${base[@]}" "${external[@]}" --show-only templates/secret.yaml)"
if grep -q '^  clickhouse-nats-password:' <<<"$secret"; then echo 'The chart Secret must not carry the password' >&2; exit 1; fi
if grep -q 'clickhouse-nats-fingerprint-key' <<<"$secret"; then echo 'The chart Secret must not carry a fingerprint key' >&2; exit 1; fi

default_key="$(helm template test "$chart" "${base[@]}" --set clickhouse.natsExistingSecret=ch-nats-v1 --show-only templates/backend-deployment.yaml)"
grep -A5 'name: CLICKHOUSE_NATS_PASSWORD' <<<"$default_key" | grep -q 'key: "password"'

for flag in 'clickhouse.natsPassword=conflict' 'clickhouse.natsExistingSecretKey=' 'clickhouse.natsExistingSecret=test-benemetrics-secrets'; do
  if helm template test "$chart" "${base[@]}" "${external[@]}" --set "$flag" >/dev/null 2>&1; then
    echo "Expected invalid setting to fail: $flag" >&2
    exit 1
  fi
done

render() {
  local scenario="$1"
  shift
  cp "$chart/templates/_helpers.tpl" "$tmp_dir/chart/templates/_helpers.tpl"
  cp "$chart/templates/secret.yaml" "$tmp_dir/chart/templates/secret.yaml"
  SCENARIO="$scenario" CHART="$tmp_dir/chart" python3 - <<'PY'
import os
from pathlib import Path

chart = Path(os.environ["CHART"])
scenario = os.environ["SCENARIO"]
deployment_lookup = 'lookup "apps/v1" "Deployment" .Release.Namespace (printf "%s-backend" (include "benemetrics.fullname" .)) | default dict'
external_lookup = 'lookup "v1" "Secret" .Release.Namespace .Values.clickhouse.natsExistingSecret'


def deployment(env):
    return f'(dict "spec" (dict "template" (dict "spec" (dict "containers" (list (dict "name" "backend" "env" (list {env})))))))'


ref = lambda name, key: f'(dict "name" "CLICKHOUSE_NATS_PASSWORD" "valueFrom" (dict "secretKeyRef" (dict "name" "{name}" "key" "{key}")))'
deployments = {
    "same": deployment(ref("ch-nats-v1", "token")),
    "managed": deployment(ref("test-benemetrics-secrets", "clickhouse-nats-password")),
    "legacy": deployment('(dict "name" "CLICKHOUSE_NATS_PASSWORD" "value" "legacy")'),
    "rotated": deployment(ref("ch-nats-v0", "token")),
    "fresh": "dict",
}
externals = {
    "mutable": '(dict "data" (dict "token" "dg=="))',
    "nokey": '(dict "immutable" true "data" (dict "other" "dg=="))',
}
helpers = chart / "templates/_helpers.tpl"
source = helpers.read_text()
assert source.count(deployment_lookup) == 1
helpers.write_text(source.replace(deployment_lookup, deployments.get(scenario, deployments["fresh"])))
secret = chart / "templates/secret.yaml"
source = secret.read_text()
assert source.count(external_lookup) == 1
secret.write_text(source.replace(external_lookup, externals.get(scenario, '(dict "immutable" true "data" (dict "token" "dg=="))')))
PY
  helm template test "$tmp_dir/chart" --is-upgrade --set encryption.key=existing-key "${base[@]}" "${external[@]}" "$@"
}

if render same --show-only templates/backend-deployment.yaml | grep -q 'type: Recreate'; then echo 'The same Secret must not restart the backend' >&2; exit 1; fi
for scenario in rotated managed legacy; do
  render "$scenario" --show-only templates/backend-deployment.yaml | grep -q 'type: Recreate'
done
if render fresh --show-only templates/backend-deployment.yaml | grep -q 'type: Recreate'; then echo 'An install must not restart the backend' >&2; exit 1; fi

for scenario in mutable nokey; do
  if render "$scenario" >/dev/null 2>&1; then
    echo "Expected $scenario Secret to be refused" >&2
    exit 1
  fi
done

cp "$chart/templates/_helpers.tpl" "$tmp_dir/chart/templates/_helpers.tpl"
python3 - "$tmp_dir/chart/templates/_helpers.tpl" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
lookup = 'lookup "apps/v1" "Deployment" .Release.Namespace (printf "%s-backend" (include "benemetrics.fullname" .)) | default dict'
env = '(dict "name" "CLICKHOUSE_NATS_PASSWORD" "valueFrom" (dict "secretKeyRef" (dict "name" "ch-nats-v1" "key" "token")))'
value = f'(dict "spec" (dict "template" (dict "spec" (dict "containers" (list (dict "name" "backend" "env" (list {env})))))))'
source = path.read_text()
assert source.count(lookup) == 1
path.write_text(source.replace(lookup, value))
PY
back="$(helm template test "$tmp_dir/chart" --is-upgrade --set encryption.key=existing-key "${base[@]}" --set clickhouse.natsPassword=own --show-only templates/backend-deployment.yaml)"
grep -q 'type: Recreate' <<<"$back"
