# Artifact Hub catalog registration

HookLarder publishes versioned Helm chart packages and Tekton tasks. The catalog metadata includes license,
category, changelog, image references, installation and support links and screenshots. The chart values use
a JSON Schema and the Tekton task uses the `tekton.dev/v1` API.

| Repository type | URL |
| --- | --- |
| Helm charts | `https://raw.githubusercontent.com/ahmershahdev/hooklarder/refs/heads/main/charts/repository` |
| Tekton tasks (Git versioning) | `https://github.com/ahmershahdev/hooklarder/tekton` |

## Registered repositories

Both catalogs are publicly indexed in Artifact Hub with Verified Publisher status:

- [HookLarder Helm chart](https://artifacthub.io/packages/helm/hooklarder/hooklarder)
- [HookLarder replay Tekton task](https://artifacthub.io/packages/tekton-task/hooklarder-tekton/hooklarder-replay)

The Helm repository is named `hooklarder` and the Tekton repository is named `hooklarder-tekton`, using Git
versioning on `main`. The registered repository IDs are in the
[Helm metadata](../charts/repository/artifacthub-repo.yml) and [Tekton metadata](../tekton/artifacthub-repo.yml).

The [official repository metadata instructions](https://artifacthub.io/docs/topics/repositories/#verified-publisher)
describe how the indexing service uses these files to establish publisher verification.
Artifact Hub grants Official status through a separate maintainer review. The released files use Sigstore
signatures, which can be independently verified with the steps below. Helm packages also have OpenPGP
provenance published alongside the chart archive. Starting with v1.0.4, the Tekton task embeds a native
Trusted Resources signature, which Artifact Hub uses for its Signed badge. The distinct Tekton package logo is
centered in the README while [native package-logo support](https://github.com/artifacthub/hub/issues/5005)
is pending upstream.

## Verify release artifacts

Starting with v1.0.1, the tagged Images workflow builds and signs chart and task files with Sigstore. Download the
chart, task, matching `.sigstore.json` bundles and catalog checksums from the
[release](https://github.com/ahmershahdev/hooklarder/releases/tag/v1.0.5).

```sh
sha256sum -c hooklarder-1.0.5.catalog-checksums.sha256
for artifact in hooklarder-1.0.5.tgz hooklarder-replay-1.0.5.yaml; do
  cosign verify-blob --bundle "$artifact.sigstore.json" \
    --certificate-identity https://github.com/ahmershahdev/hooklarder/.github/workflows/images.yml@refs/tags/v1.0.5 \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com "$artifact"
done
```

Install a verified chart with `helm upgrade --install hooklarder ./hooklarder-1.0.5.tgz` after provisioning the
[required dependencies and Secrets](../charts/hooklarder/README.md). Install the verified Tekton manifest with
`kubectl apply -f hooklarder-replay-1.0.5.yaml` in the task namespace.

## Helm provenance

Download the chart and its matching `.tgz.prov` file from the release. Helm 4.3 or later can read the
[ASCII-armored public key](../charts/repository/hooklarder-release-signing.asc) directly.

```sh
helm verify hooklarder-1.0.5.tgz --keyring hooklarder-release-signing.asc
```

The release-signing key fingerprint is `2B13464D591DDFF2F8ED3E62E08A4AFDF9804DCE`. The provenance binds
the exact chart archive digest to the signing key. The Sigstore bundle remains independently verifiable.

## Native Tekton signature

The replay Task also carries a `tekton.dev/signature` annotation verified against the official Tekton v1 checksum.
Its [public key](../tekton/hooklarder-replay/signing.pub) is available in the catalog. Configure a matching
`VerificationPolicy` using the [Tekton Trusted Resources guide](https://tekton.dev/docs/pipelines/trusted-resources/)
to enforce verification during remote resolution. The
[Tekton signature CI check](https://github.com/ahmershahdev/hooklarder/actions/runs/50523134488) validates the
embedded signature against the pinned Tekton v1.19.0 implementation.

## Image vulnerability reports

The [Image security workflow](https://github.com/ahmershahdev/hooklarder/actions/workflows/image-security.yml)
scans each signed release architecture and retains complete Trivy JSON reports. The 1.0.5 release check
reported zero high or critical findings on either architecture. Medium and low findings without available fixes
remain visible in the [scan output](https://github.com/ahmershahdev/hooklarder/actions/runs/50524100156).
