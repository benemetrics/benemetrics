#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

pod="$(helm template test "$chart" "${base[@]}" --show-only templates/backend-deployment.yaml)"
service="$(helm template test "$chart" "${base[@]}" --show-only templates/backend-service.yaml)"
grep -A2 'name: grpc' <<<"$pod" | grep -q 'containerPort: 4317' || fail 'the backend must expose the OTLP gRPC port 4317'
grep -A1 'name: OTLP_GRPC_PORT' <<<"$pod" | grep -q 'value: "4317"' || fail 'the backend must be told its gRPC port'
grep -A3 'name: grpc' <<<"$service" | grep -q 'port: 4317' || fail 'the service must expose the gRPC port'

custom="$(helm template test "$chart" "${base[@]}" --set backend.grpcPort=4400 --show-only templates/backend-deployment.yaml)"
grep -A1 'name: OTLP_GRPC_PORT' <<<"$custom" | grep -q 'value: "4400"' || fail 'the gRPC port must be configurable'

off="$(helm template test "$chart" "${base[@]}" --set backend.grpcPort=0 --show-only templates/backend-deployment.yaml)"
if grep -q 'name: grpc' <<<"$off"; then
  fail 'a disabled gRPC port must not render'
fi
