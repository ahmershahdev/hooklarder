#!/usr/bin/env bash
set -euo pipefail

namespace=hooklarder-demo
source_name=checkout
image_tag=kind-demo
if [[ "$#" == 1 && "$1" == --ci ]]; then
  [[ $(kubectl config current-context) == kind-hooklarder-helm ]]
  image_tag=helm-ci
elif [[ "$#" == 0 ]]; then
  if kind get clusters | grep -Fxq hooklarder-demo; then
    echo 'The hooklarder-demo cluster already exists. Use a fresh cluster for the demo.' >&2
    exit 1
  fi
  umask 077
  demo_dir=$(mktemp -d)
  export KUBECONFIG="$demo_dir/kubeconfig"
  kind create cluster --name hooklarder-demo --kubeconfig "$KUBECONFIG" \
    --image kindest/node:v1.36.4@sha256:099e049362a1526b2db71494e1947aae99bd16290d7c895f2b7ea312e3cbfaed
  docker build -t "hooklarder:$image_tag" .
  kind load docker-image "hooklarder:$image_tag" --name hooklarder-demo
else
  echo 'Usage: bash scripts/demo-kind.sh' >&2
  exit 1
fi

source scripts/kind-fixture.sh
setup_fixture
install_fixture
start_forwards

api() {
  curl --max-time 10 -fsS -H "Authorization: Bearer $token" "$web/api/$1"
}
delivered() {
  api "events/$1" | jq -e '.status == "delivered"' >/dev/null
}
first_body='{"type":"payment.succeeded","id":"demo-1","amount":4200}'
first=$(send_body "$first_body" | jq -er .id)
wait_for delivered "$first"
baseline_ready() {
  api baselines | jq -e '.[] | select(.source == "checkout" and .eventType == "payment.succeeded")' >/dev/null
}
wait_for baseline_ready
echo 'Stored and delivered the original webhook with amount as a number'

second=$(send_body '{"type":"payment.succeeded","id":"demo-2","amount":"4200"}' | jq -er .id)
wait_for delivered "$second"
breaking_alert() {
  api alerts | jq -e '.[] | select(.first.source == "checkout" and .first.breaking) | .first.changes[] |
    select(.path == ["amount"] and .beforeSample.json == "4200" and .afterSample.json == "\"4200\"")'
}
change=$(wait_for breaking_alert)
printf '%s\n' "$change" | jq -r '"Detected breaking change: " + (.path | join(".")) + " " + .beforeSample.json + " -> " + .afterSample.json'

replay=$(curl --max-time 10 -fsS -X POST "$web/api/events/$first/replay" -H "Origin: $web" \
  -H "Authorization: Bearer $token" -H "Idempotency-Key: demo-replay" | jq -er .id)
replay_delivered() {
  api "events/$first" | jq -e --arg replay "$replay" '.deliveries[] | select(.id == $replay and .status == "delivered")' >/dev/null
}
wait_for replay_delivered
expected=$(printf '%s' "$first_body" | base64 | tr -d '\n')
curl --max-time 10 -fsS "$handler/received" |
  jq -e --arg event "$first" --arg delivery "$replay" --arg body "$expected" \
    '.[] | select(.eventId == $event and .deliveryId == $delivery and .body == $body)' >/dev/null
echo 'Replayed and verified the original raw bytes and stable event ID'

if [[ "$#" == 0 ]]; then
  printf '\nInspect the console after the demo:\n'
  printf 'export KUBECONFIG=%q\n' "$KUBECONFIG"
  printf 'kubectl -n %s get secret hooklarder-api -o jsonpath="{.data.token}" | base64 -d\n' "$namespace"
  printf 'kubectl -n %s port-forward service/hooklarder-web 31000:3000\n' "$namespace"
  printf 'Open %s/app/ and use the generated token.\n' "$web"
fi
