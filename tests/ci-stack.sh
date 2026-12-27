#!/usr/bin/env bash
set -euo pipefail

data="$(mktemp -d)"
export WATCH_DATA="$data"
export WATCH_PRESENCE_TOKEN=ci-presence-token
export JICOFO_AUTH_PASSWORD=ci-jicofo-password-for-testing
export JVB_AUTH_PASSWORD=ci-jvb-password-for-testing
compose=(docker compose --project-name watch-ci --env-file stack/.env.example -f stack/jitsi.yml)
presence=(curl --fail --silent --show-error --max-time 3 -H 'Host: muc.meet.jitsi'
          -H "Authorization: Bearer $WATCH_PRESENCE_TOKEN")

cleanup() {
  result="$?"
  if [[ "$result" != 0 ]]; then
    "${compose[@]}" ps --all
    "${compose[@]}" logs --tail 60
  fi
  "${compose[@]}" down --timeout 5
  sudo rm -rf "$data"
  return "$result"
}
trap cleanup EXIT

for mount in web web-storage prosody prosody-storage jicofo jvb; do
  sudo install -d -o 1000 -g 1000 -m 0700 "$data/jitsi/$mount"
done
"${compose[@]}" up -d

ready=false
for attempt in {1..50}; do
  if curl --fail --silent --max-time 3 http://127.0.0.1:8000/config.js > /dev/null &&
     curl --fail --silent --max-time 3 http://127.0.0.1:8888/about/health > /dev/null &&
     curl --fail --silent --max-time 3 http://127.0.0.1:8080/about/health > /dev/null &&
     "${presence[@]}" http://127.0.0.1:5280/watch_presence |
       jq -e '.participants == 0 and .conferences == 0 and .idle_seconds >= 0' > /dev/null; then
    ready=true
    break
  fi
  sleep 2
done
[[ "$ready" == true ]]
curl --fail --silent http://127.0.0.1:8000/external_api.js > /dev/null
"${presence[@]}" -X POST http://127.0.0.1:5280/watch_presence/drain > /dev/null
"${presence[@]}" -X POST http://127.0.0.1:5280/watch_presence/release > /dev/null
[[ "$(curl --silent --output /dev/null --write-out '%{http_code}' -H 'Host: muc.meet.jitsi' \
        http://127.0.0.1:5280/watch_presence)" == 403 ]]
