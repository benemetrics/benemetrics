#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

sha() { printf '%s' "$1" | sha256sum | cut -d' ' -f1; }

rendered="$(helm template test "$chart" "${base[@]}")"
secret="$(printf '%s\n' "$rendered" | sed -n '/^kind: Secret/,/^---/p')"
value() { sed -n "s/^  $1: \"\\(.*\\)\"\$/\\1/p" <<<"$secret"; }

valkey="$(value valkey-password)"
clickhouse="$(value clickhouse-password)"
test -n "$valkey" && test -n "$clickhouse" || fail 'the Secret must carry the generated passwords'

grep -q "checksum/password: $(sha "$valkey")" <<<"$rendered" || fail 'the Valkey pod must hash the password the Secret holds'
grep -q "checksum/credentials: $(sha "$clickhouse")" <<<"$rendered" || fail 'the ClickHouse pod must hash the password the Secret holds'

for key in nats-auth-password clickhouse-nats-password postgres-password object-storage-access-key-id object-storage-secret-access-key; do
  test -n "$(value $key)" || fail "the Secret must carry $key"
done
backend="$(printf '%s\n' "$rendered" | awk '/^# Source: benemetrics\/templates\/backend-deployment.yaml/{f=1} f&&/checksum\/secret:/{print $2; exit}')"
nats="$(printf '%s\n' "$rendered" | awk '/^# Source: benemetrics\/templates\/dependencies\/nats.yaml/{f=1} f&&/checksum\/secret:/{print $2; exit}')"
test -n "$backend" && test "$backend" = "$nats" || fail 'every pod must hash the same Secret'
