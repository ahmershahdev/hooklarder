#!/usr/bin/env bash
set -euo pipefail

[[ $(kubectl config current-context) == kind-hooklarder-archive ]]
kind load image-archive "$1" --name hooklarder-archive
kubectl run hooklarder-archive-smoke --image="$2" --image-pull-policy=Never --restart=Never \
  --overrides='{"spec":{"automountServiceAccountToken":false,"securityContext":{"runAsNonRoot":true,"runAsUser":1000}}}' \
  --command -- sh -ec 'node --version; test ! -e /usr/local/lib/node_modules/npm; test ! -e /usr/local/bin/npm; apk info -e "busybox>=1.37.0-r35" "busybox-binsh>=1.37.0-r35" "ssl_client>=1.37.0-r35" "libcrypto3>=3.5.10-r0" "libssl3>=3.5.10-r0"'
kubectl wait --for=jsonpath='{.status.phase}'=Succeeded pod/hooklarder-archive-smoke --timeout=90s
kubectl logs hooklarder-archive-smoke | grep -E '^v24\.'
