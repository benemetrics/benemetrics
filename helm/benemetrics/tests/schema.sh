#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

helm template test "$chart" "${base[@]}" >/dev/null || fail 'The default values must satisfy the schema'

for flag in \
  bogus=1 \
  config.initRetryAtempts=3 \
  config.logLevel=debug \
  backend.probes.startup.failureThresold=3 \
  consumer.probes.liveness.enabeld=true \
  networkPolicy.allowFrom.postgress[0].podSelector.matchLabels.a=b \
  dependencies.postgres.existingSecretKeys=x \
  dependencies.valkey.bucket.create=true \
  dependencies.objectStorage.existingSecret=x; do
  if helm template test "$chart" "${base[@]}" --set "$flag" >/dev/null 2>&1; then
    fail "Expected an unknown key to be refused: $flag"
  fi
done

for flag in \
  config.initRetryAttempts=abc \
  config.initRetryAttempts=0 \
  config.initRetryDelayMs=-1 \
  consumer.healthPort=0 \
  consumer.healthPort=70000 \
  consumer.replicaCount=-1 \
  backend.probes.startup.failureThreshold=0 \
  backend.probes.liveness.periodSeconds=0 \
  consumer.probes.readiness.failureThreshold=abc \
  networkPolicy.enabled=maybe \
  database.port=0 \
  valkey.port=abc \
  nats.streamMaxBytes=abc \
  dependencies.postgres.enabled=maybe \
  dependencies.postgres.persistence.size=lots \
  dependencies.nats.maxFileStore=big \
  serviceAccount.create=maybe \
  database.sslMode=sometimes; do
  if helm template test "$chart" "${base[@]}" --set "$flag" >/dev/null 2>&1; then
    fail "Expected an invalid value to be refused: $flag"
  fi
done

for flag in \
  config.initRetryAttempts=10 \
  consumer.healthPort=9000 \
  networkPolicy.enabled=false \
  database.sslMode=require \
  dependencies.postgres.persistence.size=20Gi \
  dependencies.nats.maxFileStore=5GB \
  dependencies.postgres.existingSecret=pg-v1; do
  helm template test "$chart" "${base[@]}" --set "$flag" >/dev/null 2>&1 || fail "Expected a valid override to be accepted: $flag"
done
