#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
args=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set objectStorage.existingSecret=managed-s3 --set objectStorage.existingSecretKeys.accessKeyId=access --set objectStorage.existingSecretKeys.secretAccessKey=secret)

for template in templates/dependencies/objectstorage.yaml templates/backend-deployment.yaml templates/consumer-deployment.yaml templates/hooks/bucket-init.yaml; do
  pod="$(helm template test "$chart" "${args[@]}" --show-only "$template")"
  grep -q 'name: "managed-s3"' <<<"$pod"
  grep -q 'key: "access"' <<<"$pod"
  grep -q 'key: "secret"' <<<"$pod"
done
rendered="$(helm template test "$chart" "${args[@]}" --set dependencies.objectStorage.enabled=false --set objectStorage.endpoint=http://s3:9000)"
secret="$(printf '%s\n' "$rendered" | sed -n '/^kind: Secret/,/^---/p')"
! grep -q '^  object-storage-access-key-id:' <<<"$secret"
! grep -q '^  object-storage-secret-access-key:' <<<"$secret"

default_keys="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set objectStorage.existingSecret=managed-s3 --show-only templates/backend-deployment.yaml)"
grep -A5 'name: S3_ACCESS_KEY_ID' <<<"$default_keys" | grep -q 'key: "accessKeyId"'
grep -A5 'name: S3_SECRET_ACCESS_KEY' <<<"$default_keys" | grep -q 'key: "secretAccessKey"'

for flag in 'objectStorage.accessKeyId=conflict' 'objectStorage.secretAccessKey=conflict' 'objectStorage.existingSecretKeys.accessKeyId=' 'objectStorage.existingSecretKeys.secretAccessKey='; do
  if helm template test "$chart" "${args[@]}" --set "$flag" >/dev/null 2>&1; then
    echo "Expected invalid setting to fail: $flag" >&2
    exit 1
  fi
done
if helm template test "$chart" "${args[@]}" --set objectStorage.existingSecret=test-benemetrics-secrets >/dev/null 2>&1; then
  echo 'objectStorage.existingSecret must not refer to the chart-managed Secret' >&2
  exit 1
fi
