#!/usr/bin/env bash
set -euo pipefail

[[ $(kubectl config current-context) == kind-hooklarder-archive ]]
kind load image-archive "$1" --name hooklarder-archive
kubectl run hooklarder-archive-smoke --image="$2" --image-pull-policy=Never --restart=Never \
  --overrides='{"spec":{"automountServiceAccountToken":false,"securityContext":{"runAsNonRoot":true,"runAsUser":1000}}}' \
  --command -- node --version
kubectl wait --for=jsonpath='{.status.phase}'=Succeeded pod/hooklarder-archive-smoke --timeout=90s
kubectl logs hooklarder-archive-smoke | grep -E '^v24\.'
