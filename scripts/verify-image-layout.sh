#!/usr/bin/env bash
set -euo pipefail

layout=$(mktemp -d)
trap 'rm -rf -- "$layout"' EXIT
tar -xf "$1" -C "$layout"
index="$layout/index.json"

blob() {
  local digest="$1"
  [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
  printf '%s/blobs/sha256/%s\n' "$layout" "${digest#sha256:}"
}

if jq -e '.manifests | length == 1 and .[0].mediaType == "application/vnd.oci.image.index.v1+json"' "$index" >/dev/null; then
  index=$(blob "$(jq -er '.manifests[0].digest' "$index")")
fi

for arch in amd64 arm64; do
  digest=$(jq -er --arg arch "$arch" '.manifests[] | select(.platform.os == "linux" and .platform.architecture == $arch) | .digest' "$index")
  attestation=$(jq -er --arg digest "$digest" '.manifests[] | select(.annotations["vnd.docker.reference.digest"] == $digest and .annotations["vnd.docker.reference.type"] == "attestation-manifest") | .digest' "$index")
  sbom=$(jq -er '.layers[] | select(.annotations["in-toto.io/predicate-type"] == "https://spdx.dev/Document") | .digest' "$(blob "$attestation")")
  jq -e '.predicate.spdxVersion | startswith("SPDX-")' "$(blob "$sbom")" >/dev/null
  jq -e '.layers | any((.annotations["in-toto.io/predicate-type"] // "") | startswith("https://slsa.dev/provenance/"))' "$(blob "$attestation")" >/dev/null
  echo "Verified linux/$arch manifest, SBOM and provenance"
done
