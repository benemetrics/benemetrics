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

pod="$(helm template test "$chart" "${base[@]}" --show-only templates/consumer-deployment.yaml)"

grep -q 'name: HEALTH_PORT' <<<"$pod" || fail 'the consumer must be told its health port'
grep -A1 'name: HEALTH_PORT' <<<"$pod" | grep -q 'value: "8081"' || fail 'the default health port is 8081'
grep -B1 -A2 'name: health' <<<"$pod" | grep -q 'containerPort: 8081' || fail 'the consumer must declare its health port'

readiness="$(probe readinessProbe <<<"$pod")"
liveness="$(probe livenessProbe <<<"$pod")"
startup="$(probe startupProbe <<<"$pod")"
grep -q 'path: /readyz' <<<"$readiness" || fail 'readiness must ask /readyz'
grep -q 'path: /livez' <<<"$liveness" || fail 'liveness must ask /livez'
grep -q 'path: /livez' <<<"$startup" || fail 'startup must ask /livez'
for block in "$readiness" "$liveness" "$startup"; do
  grep -q 'port: health' <<<"$block" || fail 'probes must use the health port'
done

custom="$(helm template test "$chart" "${base[@]}" --set consumer.healthPort=9100 --set consumer.probes.liveness.enabled=false --show-only templates/consumer-deployment.yaml)"
grep -A1 'name: HEALTH_PORT' <<<"$custom" | grep -q 'value: "9100"' || fail 'the health port must be configurable'
if grep -q 'livenessProbe:' <<<"$custom"; then
  fail 'a disabled probe must not render'
fi

grep -q 'http://test-benemetrics-backend:80/' <<<"$pod" || fail 'wait-for-api must call the Service port'
service_port="$(helm template test "$chart" "${base[@]}" --set backend.service.port=8080 --show-only templates/consumer-deployment.yaml)"
grep -q 'http://test-benemetrics-backend:8080/' <<<"$service_port" || fail 'wait-for-api must follow backend.service.port'
