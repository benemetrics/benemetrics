#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
rendered="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test)"
nats="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --show-only templates/dependencies/nats.yaml)"
config="$(printf '%s\n' "$nats" | sed -n '/nats-server.conf: |/,/^---/p')"
statefulset="$(printf '%s\n' "$nats" | sed -n '/^kind: StatefulSet/,/^---/p')"
secret="$(printf '%s\n' "$rendered" | sed -n '/^kind: Secret/,/^---/p')"

grep -q 'password: \$NATS_AUTH_PASSWORD' <<<"$config"
grep -q 'name: NATS_AUTH_PASSWORD' <<<"$statefulset"
grep -q 'key: nats-auth-password' <<<"$statefulset"
grep -q 'name: test-benemetrics-secrets' <<<"$statefulset"
password="$(sed -n 's/^  nats-auth-password: "\([^"]*\)"/\1/p' <<<"$secret")"
test -n "$password"
! grep -Fq "$password" <<<"$config"
grep -q 'password: \$CLICKHOUSE_NATS_PASSWORD' <<<"$config"
grep -q 'name: CLICKHOUSE_NATS_PASSWORD' <<<"$statefulset"
grep -q 'key: "clickhouse-nats-password"' <<<"$statefulset"
internal_password="$(sed -n 's/^  clickhouse-nats-password: "\([^"]*\)"/\1/p' <<<"$secret")"
test -n "$internal_password"
test "$internal_password" != 'sentries-dev-internal-pass'
! grep -Fq "$internal_password" <<<"$config"
for deployment in backend consumer; do
  pod="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --show-only "templates/$deployment-deployment.yaml")"
  grep -q 'name: test-benemetrics-secrets' <<<"$pod"
  grep -q 'key: nats-auth-password' <<<"$pod"
done
backend="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --show-only templates/backend-deployment.yaml)"
grep -q 'key: "clickhouse-nats-password"' <<<"$backend"
if grep -q 'FINGERPRINT_KEY' <<<"$backend"; then
  echo 'The backend must derive the NATS fingerprint from its database URL' >&2
  exit 1
fi
if grep -q 'clickhouse-nats-fingerprint-key' <<<"$secret"; then
  echo 'The chart Secret must not carry a fingerprint key' >&2
  exit 1
fi

configured="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set nats.auth.password=explicit-password)"
grep -q 'nats-auth-password: "explicit-password"' <<<"$configured"
! grep -Fq 'password: "explicit-password"' <<<"$(printf '%s\n' "$configured" | sed -n '/nats-server.conf: |/,/^---/p')"

if helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set dependencies.nats.enabled=false --set nats.servers=nats://nats:4222 --set clickhouse.natsUrl=nats:4222 >/dev/null 2>&1; then
  echo 'External NATS must require its internal password' >&2
  exit 1
fi
external="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --set dependencies.nats.enabled=false --set nats.servers=nats://nats:4222 --set clickhouse.natsUrl=nats:4222 --set clickhouse.natsPassword=external-password)"
grep -q 'clickhouse-nats-password: "external-password"' <<<"$external"
