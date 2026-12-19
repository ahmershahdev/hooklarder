#!/usr/bin/env bash
set -euo pipefail

[[ $(kubectl config current-context) == kind-hooklarder-archive ]]
kind load image-archive "$1" --name hooklarder-archive
kubectl run hooklarder-archive-smoke --image="$2" --image-pull-policy=Never --restart=Never \
  --overrides='{"spec":{"automountServiceAccountToken":false,"securityContext":{"runAsNonRoot":true,"runAsUser":1000}}}' \
  --command -- node -e 'const assert = require("node:assert/strict"); const fs = require("node:fs"); assert.equal(process.getuid(), 1000); for (const file of ["/bin/sh", "/bin/busybox", "/usr/bin/apt", "/usr/local/bin/npm", "/usr/local/lib/node_modules/npm"]) assert.equal(fs.existsSync(file), false, file); console.log(process.version)'
kubectl wait --for=jsonpath='{.status.phase}'=Succeeded pod/hooklarder-archive-smoke --timeout=90s
kubectl logs hooklarder-archive-smoke | grep -E '^v24\.'
