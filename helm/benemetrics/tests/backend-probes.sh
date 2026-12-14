#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

probe() {
  awk -v name="$1" '$0 ~ "^ *" name ":" { found = 1; next } found && /^ *(startupProbe|readinessProbe|livenessProbe|resources|securityContext|env|ports|volumeMounts):/ { exit } found { print }'
}

pod="$(helm template test "$chart" "${base[@]}" --show-only templates/backend-deployment.yaml)"

startup="$(probe startupProbe <<<"$pod")"
readiness="$(probe readinessProbe <<<"$pod")"
liveness="$(probe livenessProbe <<<"$pod")"
grep -q 'path: /livez' <<<"$startup" || fail 'startup must ask /livez, which renders nothing'
grep -q 'path: /livez' <<<"$liveness" || fail 'liveness must ask /livez, which renders nothing'
grep -q 'path: /$' <<<"$readiness" || fail 'readiness must ask the page the users get'
for block in "$startup" "$readiness" "$liveness"; do
  grep -q 'port: http' <<<"$block" || fail 'probes must use the http port'
done

custom="$(helm template test "$chart" "${base[@]}" --set backend.probes.liveness.enabled=false --show-only templates/backend-deployment.yaml)"
if grep -q 'livenessProbe:' <<<"$custom"; then
  fail 'a disabled probe must not render'
fi
