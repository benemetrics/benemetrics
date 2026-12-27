#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
render() {
  helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --show-only templates/dependencies/objectstorage.yaml "$@"
}

grep -A1 'name: RUSTFS_DURABILITY_MODE' <(render) | grep -q 'value: "relaxed"'
grep -A1 'name: RUSTFS_DURABILITY_MODE' <(render --set dependencies.objectStorage.durabilityMode=strict) | grep -q 'value: "strict"'
! render --set dependencies.objectStorage.durabilityMode=sometimes >/dev/null 2>&1
