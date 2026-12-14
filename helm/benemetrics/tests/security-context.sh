#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

for template in templates/backend-deployment.yaml templates/consumer-deployment.yaml templates/dependencies/postgres.yaml templates/dependencies/clickhouse.yaml templates/dependencies/nats.yaml templates/dependencies/valkey.yaml templates/dependencies/objectstorage.yaml templates/hooks/bucket-init.yaml templates/tests/test-connection.yaml; do
  rendered="$(helm template test "$chart" "${base[@]}" --show-only "$template")"
  pods="$(grep -c '^ *containers:' <<<"$rendered" || true)"
  containers="$(grep -c '^ *image: ' <<<"$rendered" || true)"
  test "$pods" -ge 1 || fail "$template has no pod"
  test "$(grep -c '^ *runAsNonRoot: true' <<<"$rendered" || true)" -eq "$pods" || fail "$template: every pod must set runAsNonRoot"
  test "$(grep -c '^ *type: RuntimeDefault' <<<"$rendered" || true)" -eq "$pods" || fail "$template: every pod must use the RuntimeDefault seccomp profile"
  test "$(grep -c '^ *allowPrivilegeEscalation: false' <<<"$rendered" || true)" -eq "$containers" || fail "$template: every container must forbid privilege escalation"
  test "$(grep -c '^ *- ALL' <<<"$rendered" || true)" -eq "$containers" || fail "$template: every container must drop all capabilities"
done

for store in postgres:70 clickhouse:101 nats:1000 valkey:999 objectstorage:10001; do
  name="${store%%:*}"
  uid="${store##*:}"
  rendered="$(helm template test "$chart" "${base[@]}" --show-only "templates/dependencies/$name.yaml")"
  grep -q "runAsUser: $uid" <<<"$rendered" || fail "$name must run as user $uid"
  grep -q "fsGroup: $uid" <<<"$rendered" || fail "$name must use fsGroup $uid"
done
for workload in backend consumer; do
  rendered="$(helm template test "$chart" "${base[@]}" --show-only "templates/$workload-deployment.yaml")"
  grep -q 'runAsUser: 1000' <<<"$rendered" || fail "$workload must run as user 1000"
  containers="$(grep -c '^ *image: ' <<<"$rendered" || true)"
  test "$(grep -c '^ *readOnlyRootFilesystem: true' <<<"$rendered" || true)" -eq "$containers" || fail "$workload: every container must have a read-only root filesystem"
  grep -q 'mountPath: /tmp' <<<"$rendered" || fail "$workload needs a writable /tmp"
done

hook="$(helm template test "$chart" "${base[@]}" --show-only templates/hooks/bucket-init.yaml)"
grep -A1 'name: HOME' <<<"$hook" | grep -q 'value: /tmp' || fail 'the bucket client needs a writable HOME'
grep -q 'mountPath: /tmp' <<<"$hook" || fail 'the bucket client needs a writable /tmp'
