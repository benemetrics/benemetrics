#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"

fail() {
  echo "$1" >&2
  exit 1
}

managed=(
  --set oidc.issuer=https://idp.example.com
  --set oidc.clientId=test
  --set dependencies.postgres.existingSecret=pg-v1
  --set dependencies.valkey.existingSecret=cache-v1
  --set clickhouse.existingSecret=ch-v1
  --set nats.auth.existingSecret=nats-v1
  --set clickhouse.natsExistingSecret=ch-nats-v1
  --set objectStorage.existingSecret=s3-v1
  --set encryption.existingSecret=key-v1
)

first="$(helm template test "$chart" "${managed[@]}")"
second="$(helm template test "$chart" "${managed[@]}")"
[ "$first" = "$second" ] || fail 'The render changes between runs although every credential is managed'

secret="$(printf '%s\n' "$first" | sed -n '/^kind: Secret/,/^---/p')"
for key in postgres-password database-url clickhouse-password nats-auth-password clickhouse-nats-password valkey-password object-storage-access-key-id object-storage-secret-access-key encryption-key; do
  if grep -q "^  $key:" <<<"$secret"; then fail "The chart Secret must not carry $key"; fi
done
