<!-- markdownlint-disable MD033 -->
<div align="center">
  <img src="https://raw.githubusercontent.com/ahmershahdev/hooklarder/v1.0.5/services/web/public/helm-logo.svg" width="96" height="96" alt="HookLarder Helm package logo">
  <h1>HookLarder Helm chart</h1>
</div>
<!-- markdownlint-enable MD033 -->

Install the intake, courier, API and web console in one namespace. MongoDB and NATS JetStream must already be
available, with durable storage and authenticated connections. Create these Secrets in the release namespace before
installing the chart. Secret names are configurable in `values.yaml`.

| Secret | Keys |
| --- | --- |
| `hooklarder-storage` | `uri` (MongoDB connection URI), `encryptionKey` (base64 32-byte AES key) |
| `hooklarder-sources` | `sources` (JSON source configuration) |
| `hooklarder-queue` | `url` (authenticated NATS URL) |
| `hooklarder-api` | `token` (operator bearer token), optional `viewerToken` |
| OIDC Secret (optional) | `issuer`, `clientId`, `clientSecret`, `sessionKey`, optional `scope`, `roleClaim`, `clientAuth` |

Set `secrets.oidc` to the name of your OIDC Secret to enable sign-in. In this mode `viewerToken` is required.
See the [repository README](https://github.com/ahmershahdev/hooklarder#readme) for source formats, tokens,
encryption and OIDC settings.

## Install the release chart

```sh
helm repo add hooklarder https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/charts/repository
helm repo update
helm upgrade --install hooklarder hooklarder/hooklarder --version 1.0.5 \
  --namespace hooklarder --create-namespace --wait
```

Create the Secrets in the release namespace before installing. The chart defaults to the signed release image
in GHCR. If registry authentication is needed, configure `imagePullSecrets`. For an offline kind installation,
download the OCI archive and Sigstore bundle from the
[v1.0.5 release](https://github.com/ahmershahdev/hooklarder/releases/tag/v1.0.5).
Verify and import them using the instructions in the release notes, then set `image.repository=hooklarder`,
`image.tag=1.0.5` and `image.pullPolicy=Never` when installing the chart.

Verify the chart archive and matching `.prov` file using Helm 4.3 or later and the published public key:

```sh
curl -fsSLO https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/charts/repository/hooklarder-release-signing.asc
helm pull hooklarder/hooklarder --version 1.0.5 --verify --keyring hooklarder-release-signing.asc
```

Signing-key fingerprint `2B13464D591DDFF2F8ED3E62E08A4AFDF9804DCE`. The release also provides Sigstore bundles.

Build an image from the repository and load it into the cluster or upload it to a registry available to your cluster.
For example, when using kind with an image named `hooklarder:local`:

```sh
helm upgrade --install hooklarder charts/hooklarder \
  --set image.repository=hooklarder,image.tag=local,image.pullPolicy=Never \
  --namespace hooklarder --create-namespace --wait
kubectl -n hooklarder port-forward service/hooklarder-web 3000:3000
```

Open `http://localhost:3000` with the configured operator or viewer token. The intake and API Services are also
available inside the release namespace. The image repository, tag, digest and pull credentials are configurable.

For TLS ingress, provision a TLS Secret and an ingress controller, set `ingress.enabled`, `ingress.host`,
`ingress.tlsSecret`, and `publicOrigin` matching the HTTPS origin. The ingress directs `/hooks` to intake and the
other paths to the web service, including authenticated API requests. All containers use a non-root user, restricted
privileges, resource requests and limits, and a read-only root filesystem. No Kubernetes API access is required.

Tune intake abuse protection with `intake.requestsPerMinute` and `intake.concurrent`. Each replica also enforces
a global rate of four times the peer rate and returns 429 or 503 with retry hints under overload.

See the [changelog](https://github.com/ahmershahdev/hooklarder/blob/main/CHANGELOG.md),
[interface screenshots](https://github.com/ahmershahdev/hooklarder#screenshots) and
[release verification instructions](https://github.com/ahmershahdev/hooklarder#container-image-releases).

| Webhook archive | Format history |
| --- | --- |
| ![Event list and delivery timeline](https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/docs/screenshots/events.webp) | ![Detected payload changes](https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/docs/screenshots/formats.webp) |
| ![Product overview](https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/docs/screenshots/landing.webp) | ![Installation guide](https://raw.githubusercontent.com/ahmershahdev/hooklarder/main/docs/screenshots/installation.webp) |

To autoscale couriers, install [KEDA](https://keda.sh/docs/2.21/deploy/) in the cluster and enable the NATS server's
private JetStream monitoring endpoint. Set `autoscaling.enabled=true` and `autoscaling.monitoringEndpoint` to a
host and port reachable from KEDA (for example `nats.messaging.svc.cluster.local:8222`). Set `autoscaling.useHttps`
when the endpoint uses HTTPS, and configure `autoscaling.account` if your stream belongs to a custom NATS account.
The scaler targets the pending work for stream `HOOKLARDER_DELIVERIES`, consumer `courier`. The minimum is one replica
because at least one courier must continuously publish stored MongoDB events to JetStream.
Set `autoscaling.lagThreshold` to the desired queue depth per replica and `autoscaling.maxReplicas` between 1 and 32.
Kubernetes manages the replica
count while autoscaling is enabled.
