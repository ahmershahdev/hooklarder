#!/usr/bin/env bash
set -euo pipefail

[[ $(kubectl config current-context) == kind-hooklarder-helm ]]
namespace=hooklarder-helm-test
source_name=test
image_tag=helm-ci
source scripts/kind-fixture.sh

setup_fixture
install_fixture --set autoscaling.enabled=true,autoscaling.maxReplicas=3,autoscaling.lagThreshold=2,autoscaling.pollingInterval=5 \
  --set-string autoscaling.monitoringEndpoint="nats.$namespace.svc.cluster.local:8222"
start_forwards
curl --max-time 10 -fsS -X POST "$handler/hold"

for i in $(seq 1 40); do
  body=$(printf '{"type":"payment.succeeded","id":"%s","amount":4200}' "$i")
  send_body "$body" >/dev/null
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
