#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
rendered="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test)"
grep -q 'image: "rustfs/rustfs:1.0.7"' <<<"$rendered"
grep -q 'image: "rustfs/rc:v0.1.38"' <<<"$rendered"
while IFS= read -r image; do
  image="${image//\"/}"
  name="${image##*/}"
  if [[ "$name" != *:* && "$name" != *@* ]] || [[ "$name" == *:latest ]]; then
    echo "Rendered chart contains an unversioned image: $image" >&2
    exit 1
  fi
done < <(sed -n 's/^ *image: //p' <<<"$rendered")
override="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set dependencies.objectStorage.clientImage.tag=v0.1.37 --show-only templates/hooks/bucket-init.yaml)"
grep -q 'image: "rustfs/rc:v0.1.37"' <<<"$override"

digest=sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
pinned="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set "image.tag=1.0.0@$digest" --set "dependencies.postgres.image.tag=18.7@$digest" --set "dependencies.clickhouse.image.tag=26.11@$digest" --set "dependencies.nats.image.tag=2.10.29@$digest" --set "dependencies.valkey.image.tag=8.1@$digest" --set "dependencies.objectStorage.image.tag=1.0.7@$digest" --set "dependencies.objectStorage.clientImage.tag=v0.1.38@$digest")"
total="$(grep -c '^ *image: ' <<<"$pinned" || true)"
test "$total" -gt 0
test "$(grep -c "^ *image: .*@$digest\"" <<<"$pinned" || true)" -eq "$total" || { echo 'Every image must accept a digest' >&2; exit 1; }
