<!-- markdownlint-disable MD033 -->
<div align="center">
  <img src="https://raw.githubusercontent.com/ahmershahdev/hooklarder/v1.0.5/services/web/public/tekton-replay-logo.svg" width="96" height="96" alt="HookLarder Tekton replay task logo">
  <h1>HookLarder replay</h1>
</div>
<!-- markdownlint-enable MD033 -->

The task starts a new run of a saved HookLarder webhook set and waits for actual handler outcomes. Empty sets,
expired or skipped events, unsuccessful handler attempts, and timeouts fail the TaskRun. A TaskRun UID is used
as the idempotency key so step retries reuse the run.

Install on Tekton Pipelines 1.19.0 or a compatible later version:

```sh
kubectl apply -f https://raw.githubusercontent.com/ahmershahdev/hooklarder/v1.0.5/tekton/hooklarder-replay/hooklarder-replay.yaml
```

Supply a `hooklarder-api` Secret containing the operator token under key `token` in the TaskRun namespace.
The `image`, `api-url`, and `saved-set-id` parameters are required. Choose an image from the signed release
or load the public release archive into kind. Optional parameters select an alternative Secret or key and the
maximum replay wait in seconds (default 1800). Use a TaskRun timeout longer than the replay wait.

To verify the signed manifest before installing it, download `hooklarder-replay-1.0.5.yaml` and its
`.sigstore.json` bundle from the [release](https://github.com/ahmershahdev/hooklarder/releases/tag/v1.0.5).

```sh
cosign verify-blob --bundle hooklarder-replay-1.0.5.yaml.sigstore.json \
  --certificate-identity https://github.com/ahmershahdev/hooklarder/.github/workflows/images.yml@refs/tags/v1.0.5 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com hooklarder-replay-1.0.5.yaml
kubectl apply -f hooklarder-replay-1.0.5.yaml
```

The task also includes a native Tekton Trusted Resources signature. Its
[public ECDSA key][native-key] is published alongside the manifest. Configure a matching `VerificationPolicy`
when using remote resolution to enforce the native signature before execution. See the
[Tekton Trusted Resources guide](https://tekton.dev/docs/pipelines/trusted-resources/).
The repository verifies the embedded signature against the official `tekton.dev/v1` task checksum in CI.

[native-key]: https://raw.githubusercontent.com/ahmershahdev/hooklarder/v1.0.5/tekton/hooklarder-replay/signing.pub

## Interface previews

| Webhook archive | Format history |
| --- | --- |
| ![Event list and delivery timeline](https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/docs/screenshots/events.webp) | ![Detected payload changes](https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/docs/screenshots/formats.webp) |
| ![Product overview](https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/docs/screenshots/landing.webp) | ![Installation guide](https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/docs/screenshots/installation.webp) |

See the [TaskRun example and API instructions](https://github.com/ahmershahdev/hooklarder#replay-a-saved-set).
The [changelog](https://github.com/ahmershahdev/hooklarder/blob/main/CHANGELOG.md) and
[release verification instructions](https://github.com/ahmershahdev/hooklarder#container-image-releases) describe
the compatible signed images and installation artifacts.
