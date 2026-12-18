# Artifact Hub catalog registration

HookLarder publishes versioned Helm chart packages and Tekton tasks. The catalog metadata includes license,
category, changelog, image references, installation and support links and screenshots. The chart values use
a JSON Schema and the Tekton task uses the `tekton.dev/v1` API.

| Repository type | URL |
| --- | --- |
| Helm charts | `https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/charts/repository` |
| Tekton tasks (Git versioning) | `https://github.com/ahmershahdev/hooklarder/tekton` |

## Register the repositories

In the [Artifact Hub control panel](https://artifacthub.io/control-panel/repositories), sign in as the repository
owner, add both repositories with their respective types, and select Git-based versioning for Tekton tasks.
For publisher verification, copy the ID of each registered repository into an `artifacthub-repo.yml` file using
the `repositoryID` field. Put the Helm file alongside `charts/repository/index.yaml` and the Tekton file in
`tekton/`. Submit the files through a pull request. Artifact Hub will validate them during indexing.

The [official repository metadata instructions](https://artifacthub.io/docs/topics/repositories/#verified-publisher)
describe publisher verification. The account registration and repository IDs are required before displaying a
verified publisher label.

## Verify release artifacts

Starting with v1.0.1, the tagged Images workflow builds and signs chart and task files with Sigstore. Download the
chart, task, matching `.sigstore.json` bundles and catalog checksums from the
[release](https://github.com/ahmershahdev/hooklarder/releases/tag/v1.0.1).

```sh
sha256sum -c hooklarder-1.0.1.catalog-checksums.sha256
for artifact in hooklarder-1.0.1.tgz hooklarder-replay-1.0.1.yaml; do
  cosign verify-blob --bundle "$artifact.sigstore.json" \
    --certificate-identity https://github.com/ahmershahdev/hooklarder/.github/workflows/images.yml@refs/tags/v1.0.1 \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com "$artifact"
done
```

Install a verified chart with `helm upgrade --install hooklarder ./hooklarder-1.0.1.tgz` after provisioning the
[required dependencies and Secrets](../charts/hooklarder/README.md). Install the verified Tekton manifest with
`kubectl apply -f hooklarder-replay-1.0.1.yaml` in the task namespace.
