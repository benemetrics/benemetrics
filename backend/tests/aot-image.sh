#!/usr/bin/env bash
set -euo pipefail

image=${1:?pass the image to test}
network=${2:-benemetrics-test}
nats=
api=
consumer=
cleanup() {
  local status=$?
  for container in "$api" "$consumer" "$nats"; do
    [[ -n "$container" ]] || continue
    if (( status != 0 )); then docker logs "$container"; fi
    docker rm -f "$container" >/dev/null
  done
}
trap cleanup EXIT

options=(
  --network "$network" --user 1000 --read-only --tmpfs /tmp
  -e DATABASE_URL=postgres://postgres:postgres@postgres-test:5432/postgres
  -e CLICKHOUSE_HOST=clickhouse -e CLICKHOUSE_NATS_PASSWORD=test
  -e CLICKHOUSE_DATABASE=aot_smoke -e CLICKHOUSE_NATS_URL=nats-aot:4222
  -e NATS_SERVERS=nats://nats-aot:4222 -e REDIS_URL=redis://valkey:6379/15
  -e S3_ENDPOINT=http://rustfs:9000 -e S3_ACCESS_KEY_ID=rustfsadmin
  -e S3_SECRET_ACCESS_KEY=rustfsadmin
)

# Workqueue streams only accept one consumer per filter. Use a fresh broker
# so the source tests' durables cannot collide with the image's durables.
nats=$(docker run -d --network "$network" --network-alias nats-aot nats:2.15.3 -js)

# Start the image the same way the chart does and check the production assets
# without a source tree mounted into the container.
api=$(docker run -d "${options[@]}" -p 127.0.0.1::31337 "$image" index.js)
api_url="http://$(docker port "$api" 31337/tcp)"
curl --retry 30 --retry-all-errors --retry-delay 1 --max-time 2 -fsS "$api_url/" -o /dev/null
curl -fsS "$api_url/assets/main.js" -o /dev/null
test "$(docker exec "$api" readlink /proc/1/exe)" = /usr/src/app/benemetrics-api

consumer=$(docker run -d "${options[@]}" -p 127.0.0.1::8081 "$image" consumer-entry.js)
consumer_url="http://$(docker port "$consumer" 8081/tcp)"
curl --retry 30 --retry-all-errors --retry-delay 1 --max-time 2 -fsS "$consumer_url/readyz" -o /dev/null
test "$(docker exec "$consumer" readlink /proc/1/exe)" = /usr/src/app/benemetrics-consumer
