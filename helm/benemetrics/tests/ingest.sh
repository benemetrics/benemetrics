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

pod="$(render ingest-deployment.yaml)"
service="$(render ingest-service.yaml)"
backend="$(render backend-deployment.yaml)"
backend_service="$(render backend-service.yaml)"

grep -q 'app.kubernetes.io/component: ingest' <<<"$pod" || fail 'the ingest pods carry their own component label'
grep -q 'name: test-benemetrics-ingest$' <<<"$pod" || fail 'the Deployment is named after the release'
grep -A1 'args:' <<<"$pod" | grep -q 'ingest-entry.js' || fail 'the pod runs ingest-entry.js'
grep -A1 'name: PORT' <<<"$pod" | grep -q 'value: "31338"' || fail 'the ingest port defaults to 31338'
grep -A1 'name: OTLP_GRPC_PORT' <<<"$pod" | grep -q 'value: "4317"' || fail 'ingest must be told its gRPC port'
grep -A2 'name: grpc' <<<"$pod" | grep -q 'containerPort: 4317' || fail 'ingest must expose the OTLP gRPC port'
grep -A3 'name: grpc' <<<"$service" | grep -q 'port: 4317' || fail 'the ingest Service must expose the gRPC port'
grep -q 'name: wait-for-api' <<<"$pod" || fail 'ingest waits for the API boot, which sets up ClickHouse and the Postgres migrations'
for name in NATS_SERVERS DATABASE_URL REDIS_URL S3_ENDPOINT INGEST_BACKLOG_MB; do
  grep -q "name: $name" <<<"$pod" || fail "ingest needs $name"
done
withdsn="$(render ingest-deployment.yaml --set selfTracking.dsn=http://key@backend.example.com/1)"
grep -A1 'name: SENTRY_DSN$' <<<"$withdsn" | grep -q 'value: "http://key@backend.example.com/1"' || fail 'ingest must receive SENTRY_DSN'
if grep -q 'name: SENTRY_DSN' <<<"$pod"; then fail 'ingest must not report errors unless a DSN is set'; fi
for name in OIDC_ISSUER OIDC_CLIENT_ID SECRETS_ENCRYPTION_KEY ALERT_EVALUATION_CRON; do
  if grep -q "name: $name" <<<"$pod"; then fail "ingest must not take $name"; fi
done

if grep -q 'OTLP_GRPC_PORT\|name: grpc' <<<"$backend"; then fail 'the UI API no longer serves gRPC'; fi
if grep -q 'name: grpc' <<<"$backend_service"; then fail 'the UI Service no longer exposes gRPC'; fi

for probe in startupProbe livenessProbe readinessProbe; do
  grep -A3 "$probe:" <<<"$pod" | grep -q 'path: /livez' || fail "$probe must ask /livez, which renders nothing"
done

hosts=(--set 'ingress.hosts[0].host=ui.example.com' --set 'ingress.hosts[0].paths[0].path=/')
ui="$(render ingress.yaml "${hosts[@]}")"
grep -B1 -A9 'host: "ui.example.com"' <<<"$ui" | grep -q 'name: test-benemetrics-backend' || fail '<host> still routes to the UI API'
if grep -q 'ingest' <<<"$ui"; then fail 'the UI Ingress carries no ingest rule'; fi

ingress="$(render ingest-ingress.yaml "${hosts[@]}")"
grep -q 'name: test-benemetrics-ingest$' <<<"$ingress" || fail 'ingest has its own Ingress'
grep -B1 -A9 'host: "ingest.ui.example.com"' <<<"$ingress" | grep -q 'name: test-benemetrics-ingest' || fail 'ingest.<host> routes to the ingest Service'
if grep -q 'test-benemetrics-backend' <<<"$ingress"; then fail 'the ingest Ingress never routes to the UI API'; fi
if grep -q 'annotations:\|ingressClassName\|tls:' <<<"$ingress"; then fail 'the ingest Ingress carries nothing by default'; fi

tuned="$(render ingest-ingress.yaml "${hosts[@]}" --set ingress.className=nginx --set-string ingress.annotations.ui=only --set-string 'ingest.ingress.annotations.nginx\.ingress\.kubernetes\.io/limit-rps=500' --set 'ingest.ingress.tls[0].secretName=ingest-tls')"
grep -q 'nginx.ingress.kubernetes.io/limit-rps: "500"' <<<"$tuned" || fail 'ingest throttles through its own annotations'
grep -q 'ingressClassName: nginx' <<<"$tuned" || fail 'ingest uses the main class by default'
grep -q 'secretName: ingest-tls' <<<"$tuned" || fail 'ingest has its own TLS'
if grep -q 'ui: only' <<<"$tuned"; then fail 'the UI annotations never reach the ingest Ingress'; fi
render ingest-ingress.yaml "${hosts[@]}" --set ingress.className=nginx --set ingest.ingress.className=traefik | grep -q 'ingressClassName: traefik' || fail 'ingest picks its own class'
tuned_ui="$(render ingress.yaml "${hosts[@]}" --set-string 'ingest.ingress.annotations.limit=1')"
if grep -q 'limit: ' <<<"$tuned_ui"; then fail 'the ingest annotations never reach the UI Ingress'; fi
if render ingest-ingress.yaml "${hosts[@]}" --set ingest.enabled=false 2>&1 | grep -q 'kind: Ingress'; then fail 'a disabled ingest has no Ingress'; fi
if render ingest-ingress.yaml "${hosts[@]}" --set ingress.enabled=false 2>&1 | grep -q 'kind: Ingress'; then fail 'no Ingress without ingress.enabled'; fi

custom="$(render ingest-deployment.yaml --set ingest.port=9100 --set ingest.grpcPort=0 --set ingest.replicaCount=5)"
grep -A1 'name: PORT' <<<"$custom" | grep -q 'value: "9100"' || fail 'the ingest port must be configurable'
grep -q 'replicas: 5' <<<"$custom" || fail 'ingest scales on its own replicas'
if grep -q 'name: grpc' <<<"$custom"; then fail 'a disabled gRPC port must not render'; fi

hpa="$(render ingest-hpa.yaml --set ingest.autoscaling.enabled=true)"
grep -q 'name: test-benemetrics-ingest' <<<"$hpa" || fail 'ingest has its own autoscaler'
if render ingest-deployment.yaml --set ingest.autoscaling.enabled=true | grep -q 'replicas:'; then fail 'an autoscaled Deployment sets no replicas'; fi
render ingest-pdb.yaml --set ingest.podDisruptionBudget.enabled=true | grep -q 'app.kubernetes.io/component: ingest' || fail 'ingest has its own PodDisruptionBudget'

policies="$(helm template test "$chart" "${base[@]}" --show-only templates/networkpolicy.yaml)"
for store in postgres nats valkey objectstorage; do
  awk -v name="test-benemetrics-$store" 'BEGIN { RS = "---\n" } $0 ~ "name: " name "\n" { print }' <<<"$policies" \
    | grep -q 'app.kubernetes.io/component: ingest' || fail "$store must accept the ingest pods"
done

off="$(helm template test "$chart" "${base[@]}" --set ingest.enabled=false)"
if grep -q 'benemetrics-ingest' <<<"$off"; then fail 'a disabled ingest renders nothing'; fi
