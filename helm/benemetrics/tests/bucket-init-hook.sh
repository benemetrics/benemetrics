#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

hook="$(helm template test "$chart" "${base[@]}" --show-only templates/hooks/bucket-init.yaml)"
grep -q '"helm.sh/hook": post-install$' <<<"$hook" || { echo 'the bucket init must run on install only, not on upgrade' >&2; exit 1; }
