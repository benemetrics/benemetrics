#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
rendered="$(helm template test "$chart" --set oidc.issuer=https://idp.example.com --set oidc.clientId=test --show-only templates/dependencies/objectstorage.yaml)"

# RustFS held 564 MiB under 10-50 KiB PUTs at 64 concurrent and 740 MiB after
# two minutes, so a 512Mi limit would OOM-kill it under replay load.
grep -A8 'resources:' <<<"$rendered" | grep -q 'memory: 1Gi'
