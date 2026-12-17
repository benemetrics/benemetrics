#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
cp -R "$chart" "$tmp_dir/chart"

for scenario in stored legacy missing; do
  cp "$chart/templates/_helpers.tpl" "$tmp_dir/chart/templates/_helpers.tpl"
  SCENARIO="$scenario" CHART="$tmp_dir/chart" python3 - <<'PY'
import os
from pathlib import Path

path = Path(os.environ["CHART"]) / "templates/_helpers.tpl"
source = path.read_text()
start = source.index('{{- define "benemetrics.clickhousePassword"')
end = source.index('{{/*\nWhere the ClickHouse NATS user', start)
part = source[start:end]
lookup = 'lookup "v1" "Secret" .Release.Namespace (include "benemetrics.secretName" .) | default dict'
scenario = os.environ["SCENARIO"]
value = {"stored": '(dict "data" (dict "clickhouse-password" "c3RvcmVkLXBhc3N3b3Jk"))', "legacy": '(dict "data" (dict "clickhouse-password" ""))', "missing": 'dict'}[scenario]
assert part.count(lookup) == 1
path.write_text(source[:start] + part.replace(lookup, value) + source[end:])
PY
  args=(--is-upgrade --set encryption.key=existing-key --set nats.auth.password=existing-app-password --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set clickhouse.natsPassword=existing-nats --set objectStorage.accessKeyId=existing-access --set objectStorage.secretAccessKey=existing-secret)
  if [[ "$scenario" == missing ]]; then
    if helm template test "$tmp_dir/chart" "${args[@]}" >/dev/null 2>&1; then
      echo 'Upgrade without the old ClickHouse Secret must fail' >&2
      exit 1
    fi
  else
    secret="$(helm template test "$tmp_dir/chart" "${args[@]}" --show-only templates/secret.yaml)"
    if [[ "$scenario" == stored ]]; then
      grep -q 'clickhouse-password: "stored-password"' <<<"$secret"
    else
      password="$(sed -n 's/^  clickhouse-password: "\([^"]*\)"/\1/p' <<<"$secret")"
      test "${#password}" -ge 24
    fi
  fi
done
