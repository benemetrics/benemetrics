#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

for deployment in backend consumer; do
  pod="$(helm template test "$chart" "${base[@]}" --show-only "templates/$deployment-deployment.yaml")"
  if grep -q 'name: SENTRY_DSN' <<<"$pod"; then fail "$deployment must not report errors unless a DSN is set"; fi
done

set_dsns=(--set selfTracking.dsn=http://key@backend.example.com/1 --set selfTracking.frontendDsn=http://key@backend.example.com/2)

backend="$(helm template test "$chart" "${base[@]}" "${set_dsns[@]}" --show-only templates/backend-deployment.yaml)"
grep -A1 'name: SENTRY_DSN$' <<<"$backend" | grep -q 'value: "http://key@backend.example.com/1"' || fail 'The backend must receive SENTRY_DSN'
grep -A1 'name: SENTRY_DSN_FRONTEND$' <<<"$backend" | grep -q 'value: "http://key@backend.example.com/2"' || fail 'The backend must receive SENTRY_DSN_FRONTEND'

consumer="$(helm template test "$chart" "${base[@]}" "${set_dsns[@]}" --show-only templates/consumer-deployment.yaml)"
grep -A1 'name: SENTRY_DSN$' <<<"$consumer" | grep -q 'value: "http://key@backend.example.com/1"' || fail 'The consumer must receive SENTRY_DSN'
if grep -q 'name: SENTRY_DSN_FRONTEND' <<<"$consumer"; then fail 'The consumer renders no pages: it must not receive SENTRY_DSN_FRONTEND'; fi

only_backend="$(helm template test "$chart" "${base[@]}" --set selfTracking.dsn=http://key@backend.example.com/1 --show-only templates/backend-deployment.yaml)"
if grep -q 'name: SENTRY_DSN_FRONTEND' <<<"$only_backend"; then fail 'An unset frontend DSN must not be rendered'; fi

ai=(--set selfTracking.aiDsn=http://key@backend.example.com/3)
if helm template test "$chart" "${base[@]}" --show-only templates/consumer-deployment.yaml | grep -q 'name: SENTRY_DSN_AI'; then fail 'The consumer must not track AI calls unless an AI DSN is set'; fi
helm template test "$chart" "${base[@]}" "${ai[@]}" --show-only templates/consumer-deployment.yaml | grep -A1 'name: SENTRY_DSN_AI$' | grep -q 'value: "http://key@backend.example.com/3"' || fail 'The consumer must receive SENTRY_DSN_AI'
if helm template test "$chart" "${base[@]}" --show-only templates/backend-deployment.yaml | grep -q 'name: SENTRY_DSN_AI'; then fail 'The API must not receive SENTRY_DSN_AI unless an AI DSN is set'; fi
helm template test "$chart" "${base[@]}" "${ai[@]}" --show-only templates/backend-deployment.yaml | grep -A1 'name: SENTRY_DSN_AI$' | grep -q 'value: "http://key@backend.example.com/3"' || fail 'The API must receive SENTRY_DSN_AI, which names the app its settings link to'
