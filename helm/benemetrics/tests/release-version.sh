#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"

app_version() {
  sed -n 's/^appVersion: *"\{0,1\}\([^" ]*\)"\{0,1\} *$/\1/p' "$1/Chart.yaml"
}

if [ $# -gt 0 ]; then
  case "$1" in *-*) exit 0 ;; esac
  version="$(app_version "$chart")"
  if [ "$version" != "${1#v}" ]; then
    echo "The chart's appVersion is \"$version\", but the release is $1: set appVersion to ${1#v} in Chart.yaml" >&2
    exit 1
  fi
  exit 0
fi

fail() {
  echo "$1" >&2
  exit 1
}
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
mkdir -p "$tmp_dir/chart/tests"
cp "$0" "$tmp_dir/chart/tests/release-version.sh"
for line in 'appVersion: "1.2.3"' 'appVersion: 1.2.3' 'appVersion: "1.2.3" '; do
  printf 'name: x\n%s\nversion: 9\n' "$line" > "$tmp_dir/chart/Chart.yaml"
  bash "$tmp_dir/chart/tests/release-version.sh" v1.2.3 || fail "a matching release must pass: $line"
  if bash "$tmp_dir/chart/tests/release-version.sh" v1.2.4 2>/dev/null; then fail "a different release must fail: $line"; fi
  if bash "$tmp_dir/chart/tests/release-version.sh" v1.2 2>/dev/null; then fail "a prefix of the version must fail: $line"; fi
  bash "$tmp_dir/chart/tests/release-version.sh" v1.3.0-rc.1 || fail "a pre-release must not need a chart change: $line"
done
test -n "$(app_version "$chart")" || fail 'the chart must declare an appVersion'
