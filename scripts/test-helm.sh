#!/usr/bin/env bash
set -euo pipefail

[[ $(kubectl config current-context) == kind-hooklarder-helm ]]
namespace=hooklarder-helm-test
kubectl create namespace "$namespace"
kubectl -n "$namespace" create configmap handler --from-file=tests/fixtures/handler.mjs
kubectl -n "$namespace" apply -f tests/helm/dependencies.yaml
for component in mongo nats handler; do
  kubectl -n "$namespace" rollout status "deployment/$component" --timeout=180s
done

token=$(openssl rand -hex 32)
signing_key=$(openssl rand -hex 32)
encryption_key=$(openssl rand -base64 32)
sources=$(jq -nc --arg secret "$signing_key" '{test: {provider: "generic", secret: $secret, target: "http://handler:3000/webhook", allowPrivate: true}}')
kubectl -n "$namespace" create secret generic hooklarder-storage \
  --from-literal=uri=mongodb://mongo:27017/hooklarder --from-literal=encryptionKey="$encryption_key"
kubectl -n "$namespace" create secret generic hooklarder-sources --from-literal=sources="$sources"
kubectl -n "$namespace" create secret generic hooklarder-queue --from-literal=url=nats://nats:4222
kubectl -n "$namespace" create secret generic hooklarder-api --from-literal=token="$token"

helm upgrade --install hooklarder charts/hooklarder --namespace "$namespace" --wait --timeout 4m \
  --set image.repository=hooklarder,image.tag=helm-ci,image.pullPolicy=Never \
  --set publicOrigin=http://127.0.0.1:31000 \
  --set autoscaling.enabled=true,autoscaling.maxReplicas=3,autoscaling.lagThreshold=2,autoscaling.pollingInterval=5 \
  --set-string autoscaling.monitoringEndpoint="nats.$namespace.svc.cluster.local:8222"

logs=$(mktemp -d)
pids=()
cleanup() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT
forward() {
  kubectl -n "$namespace" port-forward --address 127.0.0.1 "service/$1" "$2:$3" >"$logs/$1.log" 2>&1 &
  pids+=("$!")
}
forward hooklarder-web 31000 3000
forward hooklarder-intake 31001 3001
forward handler 31003 3000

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

web=http://127.0.0.1:31000
handler=http://127.0.0.1:31003
intake=http://127.0.0.1:31001
wait_for curl --max-time 10 -fsS -o /dev/null "$web/"
wait_for curl --max-time 10 -fsS -o /dev/null "$handler/received"
intake_ready() { [[ $(curl --max-time 10 -s -o /dev/null -w '%{http_code}' "$intake/hooks/test") == 404 ]]; }
wait_for intake_ready
wait_for curl --max-time 10 -fsS -o /dev/null -H "Authorization: Bearer $token" "$web/api/events?limit=1"
curl --max-time 10 -fsS -X POST "$handler/hold"

for i in $(seq 1 40); do
  body=$(printf '{"type":"payment.succeeded","id":"%s","amount":4200}' "$i")
  signature=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$signing_key" -r | awk '{print $1}')
  curl --max-time 10 -fsS -o /dev/null -X POST "$intake/hooks/test" \
    -H "X-HookLarder-Signature: sha256=$signature" -H "Content-Type: application/json" --data-binary "$body"
done

scaled() {
  local replicas
  replicas=$(kubectl -n "$namespace" get deployment hooklarder-courier -o jsonpath='{.status.readyReplicas}')
  [[ ${replicas:-0} -ge 2 ]]
}
wait_for scaled
echo 'Courier scaled to at least two ready replicas from queued events'
curl --max-time 10 -fsS -X POST "$handler/release"
delivered() {
  curl --max-time 10 -fsS -H "Authorization: Bearer $token" "$web/api/events?source=test&status=delivered&limit=100" |
    jq -e '.events | length == 40' >/dev/null
}
wait_for delivered
echo 'All 40 signed events delivered through the installed chart'
