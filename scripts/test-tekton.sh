#!/usr/bin/env bash
set -euo pipefail

namespace=hooklarder-tekton-test
kubectl create namespace "$namespace"
kubectl -n "$namespace" create serviceaccount runner
kubectl -n "$namespace" patch serviceaccount runner --patch '{"automountServiceAccountToken":false}'
token=$(openssl rand -hex 32)
kubectl -n "$namespace" create secret generic hooklarder-api --from-literal=token="$token"
kubectl -n "$namespace" create configmap fixture-api --from-file=server.mjs=tests/tekton-fixture.mjs
kubectl -n "$namespace" apply -f tests/tekton-fixture.yaml
kubectl -n "$namespace" rollout status deployment/fixture-api --timeout=120s
kubectl -n "$namespace" apply -f tekton/hooklarder-replay/hooklarder-replay.yaml

run_task() {
  local name="$1" id="$2"
  kubectl -n "$namespace" apply -f - <<EOF
apiVersion: tekton.dev/v1
kind: TaskRun
metadata:
  name: $name
spec:
  serviceAccountName: runner
  timeout: 3m
  taskRef:
    name: hooklarder-replay
  params:
    - name: image
      value: hooklarder:tekton-ci
    - name: api-url
      value: http://fixture-api:3000
    - name: saved-set-id
      value: $id
    - name: timeout-seconds
      value: "20"
EOF
}

run_task replay-success 00000000-0000-4000-8000-000000000001
kubectl -n "$namespace" wait --for=condition=Succeeded taskrun/replay-success --timeout=180s
kubectl -n "$namespace" logs -l tekton.dev/taskRun=replay-success -c step-replay | grep -F 'Delivered: 2 Dead: 0 Skipped: 0 Handler errors: 0'

run_task replay-failure 00000000-0000-4000-8000-000000000002
kubectl -n "$namespace" wait --for=condition=Succeeded=False taskrun/replay-failure --timeout=180s
kubectl -n "$namespace" logs -l tekton.dev/taskRun=replay-failure -c step-replay | grep -F 'Replay set failed'
