#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

for file in backend-deployment consumer-deployment; do
  pod="$(helm template test "$chart" "${base[@]}" --show-only "templates/$file.yaml")"
  attempts="$(grep -A1 'name: INIT_RETRY_ATTEMPTS' <<<"$pod" | sed -n 's/.*value: "\([0-9]*\)".*/\1/p')"
  delay="$(grep -A1 'name: INIT_RETRY_DELAY_MS' <<<"$pod" | sed -n 's/.*value: "\([0-9]*\)".*/\1/p')"
  [ -n "$attempts" ] && [ -n "$delay" ] || fail "$file must pass the boot retry settings"
  if [ $((attempts * delay)) -lt 120000 ]; then
    fail "$file waits only $((attempts * delay)) ms for its stores, needs at least 120000"
  fi

  threshold="$(grep -A8 'startupProbe:' <<<"$pod" | sed -n 's/.*failureThreshold: \([0-9]*\).*/\1/p')"
  period="$(grep -A8 'startupProbe:' <<<"$pod" | sed -n 's/.*periodSeconds: \([0-9]*\).*/\1/p')"
  if [ $((threshold * period * 1000)) -le $((3 * attempts * delay)) ]; then
    fail "$file startup probe gives up after $((threshold * period)) s, before three sequential store waits of $((attempts * delay / 1000)) s each can end"
  fi
done
