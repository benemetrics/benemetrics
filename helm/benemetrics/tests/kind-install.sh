#!/usr/bin/env bash
# Installs the chart on a throwaway kind cluster, checks what only a running
# cluster can show (non-root pods, enforced NetworkPolicies, Valkey
# authentication, the consumer's probes) and upgrades it through a credential
# rotation. Needs docker, kind, kubectl and helm, and the application image
# built as $IMAGE (default benemetrics:kind). Slow: run it in CI or by hand.
# The image is imported without `kind load`, which asks for every platform of a
# pulled multi-arch image and fails when only the runner's was downloaded.
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
image="${IMAGE:-benemetrics:kind}"
cluster="${KIND_CLUSTER:-benemetrics-chart-test}"
namespace=benemetrics
release=test
name="$release-benemetrics"
kubectl() { command kubectl --context "kind-$cluster" -n "$namespace" "$@"; }

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

cleanup() {
  if [[ -z "${KEEP_CLUSTER:-}" ]]; then
    kind delete cluster --name "$cluster" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

kind get clusters | grep -qx "$cluster" || kind create cluster --name "$cluster" --wait 120s
docker save "$image" | docker exec --privileged -i "$cluster-control-plane" ctr --namespace=k8s.io images import --digests --snapshotter=overlayfs -
command kubectl --context "kind-$cluster" create namespace "$namespace" --dry-run=client -o yaml | command kubectl --context "kind-$cluster" apply -f -

cat <<YAML | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: idp
  labels: { app: idp }
spec:
  containers:
    - name: idp
      image: $image
      imagePullPolicy: Never
      command:
        - bun
        - -e
        - |
          const base = "http://idp:8080";
          Bun.serve({ port: 8080, fetch: () => Response.json({
            issuer: base,
            authorization_endpoint: base + "/auth",
            token_endpoint: base + "/token",
            jwks_uri: base + "/jwks",
            response_types_supported: ["code"],
            subject_types_supported: ["public"],
            id_token_signing_alg_values_supported: ["RS256"],
          }) });
---
apiVersion: v1
kind: Service
metadata:
  name: idp
spec:
  selector: { app: idp }
  ports:
    - port: 8080
YAML

for version in v1 v2; do
  cat <<YAML | kubectl apply -f -
apiVersion: v1
kind: Secret
metadata:
  name: ch-nats-$version
immutable: true
stringData:
  password: password-$version
YAML
done
kubectl create secret generic ch-nats-mutable --from-literal=password=mutable --dry-run=client -o yaml | kubectl apply -f -

values=(
  --set "image.repository=${image%%:*}" --set "image.tag=${image##*:}" --set image.pullPolicy=Never
  --set oidc.issuer=http://idp:8080 --set oidc.clientId=test
  --set 'backend.extraEnv[0].name=OIDC_ALLOW_INSECURE_HTTP' --set-string 'backend.extraEnv[0].value=true'
  --set 'consumer.extraEnv[0].name=OIDC_ALLOW_INSECURE_HTTP' --set-string 'consumer.extraEnv[0].value=true'
  --set backend.replicaCount=1
)
install() {
  helm upgrade --install "$release" "$chart" --kube-context "kind-$cluster" -n "$namespace" --wait --timeout 15m "${values[@]}" "$@"
}

install --set clickhouse.natsExistingSecret=ch-nats-v1
kubectl rollout status "deployment/$name-backend" --timeout=120s

secret() { kubectl get secret "$name-secrets" -o "jsonpath={.data.$1}" | base64 -d; }
valkey_password="$(secret valkey-password)"
test "${#valkey_password}" -eq 32 || fail 'the chart must generate a Valkey password'
encryption_key="$(secret encryption-key)"
test "$(printf '%s' "$encryption_key" | base64 -d | wc -c)" -eq 32 || fail 'the chart must generate a 32-byte encryption key'

kubectl exec "deploy/$name-consumer" -- bun -e "fetch('http://127.0.0.1:8081/readyz').then((r) => process.exit(r.status === 200 ? 0 : 1))" || fail 'the consumer must answer /readyz'

# The NATS image is one binary with no `id`: the kubelet enforces its pod's user.
for store in postgres:70 clickhouse:101 nats:1000 valkey:999 objectstorage:10001; do
  if [[ "${store%%:*}" == nats ]]; then
    uid="$(kubectl get pod "$name-nats-0" -o jsonpath='{.spec.securityContext.runAsUser}')"
  else
    uid="$(kubectl exec "statefulset/$name-${store%%:*}" -- id -u)"
  fi
  test "$uid" = "${store##*:}" || fail "${store%%:*} runs as user $uid, expected ${store##*:}"
done
for workload in backend consumer; do
  uid="$(kubectl exec "deploy/$name-$workload" -- bun -e 'console.log(process.getuid())')"
  test "$uid" = 1000 || fail "$workload runs as user $uid"
done

for workload in backend consumer; do
  kubectl exec "deploy/$name-$workload" -- bun -e "try { await Bun.write('/usr/src/app/probe', 'x'); process.exit(1) } catch {} await Bun.write('/tmp/probe', 'x')" || fail "$workload must have a read-only root and a writable /tmp"
done

client() {
  local labels="$1"
  shift
  kubectl run "client-$RANDOM" --rm -i --restart=Never --quiet --image=valkey/valkey:8.1.12-alpine3.24 --labels="$labels" --command -- "$@"
}
member="app.kubernetes.io/name=benemetrics,app.kubernetes.io/instance=$release,app.kubernetes.io/component=backend"
answer="$(client "$member" valkey-cli -h "$name-valkey" ping 2>&1 || true)"
grep -q 'NOAUTH' <<<"$answer" || fail "an unauthenticated client must be refused, got: $answer"
for _ in 1 2 3 4 5; do
  answer="$(client "$member" valkey-cli -h "$name-valkey" -a "$valkey_password" --no-auth-warning ping 2>&1 || true)"
  grep -q 'PONG' <<<"$answer" && break
  sleep 3
done
grep -q 'PONG' <<<"$answer" || fail "the chart's pods must reach Valkey with the password, got: $answer"
if client "app=outsider" timeout 10 valkey-cli -h "$name-valkey" -a "$valkey_password" --no-auth-warning ping >/dev/null 2>&1; then
  fail 'a pod outside the chart must not reach Valkey'
fi

install --set clickhouse.natsExistingSecret=ch-nats-v1
test "$(secret valkey-password)" = "$valkey_password" || fail 'an upgrade must keep the Valkey password'
test "$(secret encryption-key)" = "$encryption_key" || fail 'an upgrade must keep the encryption key'

install --set clickhouse.natsExistingSecret=ch-nats-v2
test "$(kubectl get "deployment/$name-backend" -o jsonpath='{.spec.strategy.type}')" = Recreate || fail 'a rotated NATS password must restart the API without overlap'
reference="$(kubectl get "statefulset/$name-nats" -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="CLICKHOUSE_NATS_PASSWORD")].valueFrom.secretKeyRef.name}')"
test "$reference" = ch-nats-v2 || fail "NATS must read the new Secret, reads $reference"
test "$(secret valkey-password)" = "$valkey_password" || fail 'a rotation must keep the Valkey password'

if output="$(install --set clickhouse.natsExistingSecret=ch-nats-mutable 2>&1)"; then
  fail 'a mutable Secret must be refused'
fi
grep -q 'must be immutable' <<<"$output" || fail "the refusal must say why, got: $output"

# A bundled Postgres keeps the password it was first started with, so this is a
# fresh install: the first release and its volumes go.
helm uninstall "$release" --kube-context "kind-$cluster" -n "$namespace" --wait
kubectl delete pvc --all --wait
for store in pg cache; do
  cat <<YAML | kubectl apply -f -
apiVersion: v1
kind: Secret
metadata:
  name: $store-v1
immutable: true
stringData:
  password: managed${store}word
YAML
done
install --set clickhouse.natsExistingSecret=ch-nats-v1 --set dependencies.postgres.existingSecret=pg-v1 --set dependencies.valkey.existingSecret=cache-v1
kubectl rollout status "deployment/$name-backend" --timeout=120s

kubectl exec "deploy/$name-consumer" -- bun -e "fetch('http://127.0.0.1:8081/readyz').then((r) => process.exit(r.status === 200 ? 0 : 1))" || fail 'the consumer must be ready with a managed Postgres password'
for key in postgres-password database-url valkey-password; do
  if kubectl get secret "$name-secrets" -o "jsonpath={.data.$key}" | grep -q .; then
    fail "the chart Secret must not carry $key"
  fi
done
answer="$(client "$member" valkey-cli -h "$name-valkey" -a managedcacheword --no-auth-warning ping 2>&1 || true)"
grep -q 'PONG' <<<"$answer" || fail "Valkey must use the managed password, got: $answer"

echo "The chart installs, enforces its policies and upgrades on kind."
