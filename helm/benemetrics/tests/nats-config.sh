#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(--set oidc.issuer=https://idp.example.com --set oidc.clientId=test)

fail() {
  echo "$1" >&2
  exit 1
}

# nats-server parses the value of an environment variable it references as
# configuration: a password such as 1234567890, 5m3kQxyz or "two words" would be
# read as a number, a duration or a syntax error. The chart hands it the
# password already quoted, and Kubernetes expands $(VAR) only for variables
# defined before it.
config="$(helm template test "$chart" "${base[@]}" --show-only templates/dependencies/nats.yaml)"
grep -q 'password: \$NATS_AUTH_PASSWORD_QUOTED' <<<"$config" || fail 'the application user must read its quoted password'
grep -q 'password: \$CLICKHOUSE_NATS_PASSWORD_QUOTED' <<<"$config" || fail 'the ClickHouse user must read its quoted password'
if grep -qE 'password: \$(NATS_AUTH_PASSWORD|CLICKHOUSE_NATS_PASSWORD)([^_]|$)' <<<"$config"; then
  fail 'a password must not be referenced unquoted'
fi
for variable in NATS_AUTH_PASSWORD CLICKHOUSE_NATS_PASSWORD; do
  grep -A1 "name: ${variable}_QUOTED" <<<"$config" | grep -q "value: '\"\$($variable)\"'" || fail "${variable}_QUOTED must wrap the password in quotes"
  source_line="$(grep -n "name: $variable\$" <<<"$config" | head -1 | cut -d: -f1)"
  quoted_line="$(grep -n "name: ${variable}_QUOTED" <<<"$config" | head -1 | cut -d: -f1)"
  test -n "$source_line" && test "$source_line" -lt "$quoted_line" || fail "$variable must be defined before ${variable}_QUOTED"
done

for flag in 'nats.auth.password=a"b' 'nats.auth.password=a\\b' 'clickhouse.natsPassword=a"b' 'clickhouse.natsPassword=a\\b'; do
  if helm template test "$chart" "${base[@]}" --set "$flag" >/dev/null 2>&1; then
    fail "Expected a password with a quote or backslash to be refused: $flag"
  fi
done
helm template test "$chart" "${base[@]}" --set 'nats.auth.password=5m3k Qx#1' --set-string clickhouse.natsPassword=1234567890 >/dev/null || fail 'digits, spaces and # are carried by the quoting'
