#!/usr/bin/env bash

web=http://127.0.0.1:31000
handler=http://127.0.0.1:31003
intake=http://127.0.0.1:31001

setup_fixture() {
  kubectl create namespace "$namespace"
  kubectl -n "$namespace" create configmap handler --from-file=tests/fixtures/handler.mjs
  sed "s|hooklarder:helm-ci|hooklarder:$image_tag|" tests/helm/dependencies.yaml | kubectl -n "$namespace" apply -f -
  for component in mongo nats handler; do
    kubectl -n "$namespace" rollout status "deployment/$component" --timeout=180s
  done

  token=$(openssl rand -hex 32)
  signing_key=$(openssl rand -hex 32)
  local encryption_key sources
  encryption_key=$(openssl rand -base64 32)
  sources=$(jq -nc --arg source "$source_name" --arg secret "$signing_key" '{($source): {provider: "generic", secret: $secret, target: "http://handler:3000/webhook", allowPrivate: true}}')
  kubectl -n "$namespace" create secret generic hooklarder-storage \
    --from-literal=uri=mongodb://mongo:27017/hooklarder --from-literal=encryptionKey="$encryption_key"
  kubectl -n "$namespace" create secret generic hooklarder-sources --from-literal=sources="$sources"
  kubectl -n "$namespace" create secret generic hooklarder-queue --from-literal=url=nats://nats:4222
  kubectl -n "$namespace" create secret generic hooklarder-api --from-literal=token="$token"
}

install_fixture() {
  helm upgrade --install hooklarder charts/hooklarder --namespace "$namespace" --wait --timeout 4m \
    --set image.repository=hooklarder,image.tag="$image_tag",image.pullPolicy=Never \
    --set publicOrigin="$web" "$@"
}

wait_for() {
  local deadline=$((SECONDS + 150))
  until "$@"; do
    if ((SECONDS >= deadline)); then
      echo "Timed out waiting for $1" >&2
      return 1
    fi
    sleep 2
  done
}

cleanup() {
  for pid in "${pids[@]}"; do
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  rm -f -- "$logs/"*.log
  rmdir "$logs"
}

forward() {
  kubectl -n "$namespace" port-forward --address 127.0.0.1 "service/$1" "$2:$3" >"$logs/$1.log" 2>&1 &
  pids+=("$!")
}

intake_ready() { [[ $(curl --max-time 10 -s -o /dev/null -w '%{http_code}' "$intake/hooks/$source_name") == 404 ]]; }

start_forwards() {
  logs=$(mktemp -d)
  pids=()
  trap cleanup EXIT
  forward hooklarder-web 31000 3000
  forward hooklarder-intake 31001 3001
  forward handler 31003 3000
  wait_for curl --max-time 10 -fsS -o /dev/null "$web/"
  wait_for curl --max-time 10 -fsS -o /dev/null "$handler/received"
  wait_for intake_ready
  wait_for curl --max-time 10 -fsS -o /dev/null -H "Authorization: Bearer $token" "$web/api/events?limit=1"
}

send_body() {
  local body="$1" signature
  signature=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$signing_key" -r | awk '{print $1}')
  curl --max-time 10 -fsS -X POST "$intake/hooks/$source_name" \
    -H "X-HookLarder-Signature: sha256=$signature" -H "Content-Type: application/json" --data-binary "$body"
}
