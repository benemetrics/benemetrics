#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

render() {
  helm template test "$chart" "${base[@]}" "${@:2}" --show-only "templates/$1"
}

for component in backend ingest consumer; do
  hpa="$(render "$component-hpa.yaml")"
  grep -q "name: test-benemetrics-$component\$" <<<"$hpa" || fail "$component scales by default"
  grep -q "minReplicas: $([ "$component" = consumer ] && echo 1 || echo 2)\$" <<<"$hpa" || fail "$component starts at its minimum"
  grep -A5 'name: memory' <<<"$hpa" | grep -q 'averageUtilization: 85' || fail "$component scales on memory at 85%"
  grep -A5 'name: cpu' <<<"$hpa" | grep -q 'averageUtilization: 75' || fail "$component scales on CPU at 75%"
  if render "$component-deployment.yaml" | grep -q 'replicas:'; then fail "an autoscaled $component sets no replicas"; fi
  if render "$component-hpa.yaml" --set "$component.autoscaling.enabled=false" 2>&1 | grep -q HorizontalPodAutoscaler; then fail "$component autoscaling turns off"; fi
  render "$component-deployment.yaml" --set "$component.autoscaling.enabled=false" --set "$component.replicaCount=4" | grep -q 'replicas: 4' || fail "$component runs replicaCount without autoscaling"
done
