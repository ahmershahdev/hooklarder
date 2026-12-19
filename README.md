<!-- markdownlint-disable MD033 -->
<div align="center">
  <img src="services/web/public/favicon.svg" width="96" height="96" alt="HookLarder logo">
  <h1>HookLarder</h1>
  <p>Keep incoming webhooks, detect format changes, and replay on demand.</p>
  <p>
    <a href="https://hooklarder.ahmershah.dev/">Website</a> ·
    <a href="https://hooklarder.ahmershah.dev/docs/">Installation</a> ·
    <a href="https://github.com/ahmershahdev/hooklarder/releases/latest">Release</a> ·
    <a href="https://github.com/ahmershahdev/hooklarder/wiki">Wiki</a>
  </p>
</div>
<!-- markdownlint-enable MD033 -->

## Project portfolio

- [Project page and screenshots](https://ahmershah.dev/projects/hooklarder)
- [Narrated walkthrough](https://ahmershah.dev/projects/hooklarder/walkthrough-720.mp4)
- [Engineering article](https://ahmershah.dev/blogs/a-webhook-success-response-is-a-durability-promise)
- [Architecture and implementation case study](https://ahmershah.dev/blogs/hooklarder-case-study-durable-webhooks)

## Screenshots

The self-hosted interface with synthetic fixture events and redacted payload samples.

| Product overview | Installation guide |
| --- | --- |
| ![HookLarder landing page](docs/screenshots/landing.webp) | ![Installation guide](docs/screenshots/installation.webp) |
| **Event archive and delivery history** | **Format change detection** |
| ![Event details and replay](docs/screenshots/events.webp) | ![Format history](docs/screenshots/formats.webp) |

## Verified quality

The [December 19, 2026 main-branch CI run](https://github.com/ahmershahdev/hooklarder/actions/runs/50536665610)
passed 393 tests across 49 test files and measured 53 application TypeScript source files.

| Coverage metric | Covered / total | Coverage |
| --- | ---: | ---: |
| Branches | 1,604 / 1,604 | **100%** |
| Statements | 1,837 / 1,837 | **100%** |
| Functions | 375 / 375 | **100%** |
| Lines | 1,571 / 1,571 | **100%** |

CI requires **100% coverage per source file** across all four metrics, using Vitest, V8, real Chromium,
MongoDB and NATS JetStream. Every measured file reached the threshold. The workflow publishes an HTML and
JSON coverage report for inspection.

| Verification | Latest verified result |
| --- | --- |
| Unit, integration, browser coverage | [393 tests passed](https://github.com/ahmershahdev/hooklarder/actions/runs/50536665610) |
| Playwright, keyboard navigation and accessibility | [Passed](https://github.com/ahmershahdev/hooklarder/actions/runs/50536665594) |
| Docker recovery and five concurrent clients | [Passed](https://github.com/ahmershahdev/hooklarder/actions/runs/50536665641) |
| Helm installation and rendering | [Passed](https://github.com/ahmershahdev/hooklarder/actions/runs/50536665657) |
| MongoDB and JetStream backup and restore | [Passed](https://github.com/ahmershahdev/hooklarder/actions/runs/50536665581) |
| 64-client stress test | [2,250 original deliveries verified](docs/performance.md) |

The stress benchmark measured 819.40 accepted events per second, recovered all 250 events queued during
a courier outage in 4.33 seconds, and recorded zero repeated handler requests in that run.
See the [benchmark conditions and limitations](docs/performance.md).

## Quick start

Install Docker with Compose and Node.js 24, then clone and configure the project.

```sh
git clone https://github.com/ahmershahdev/hooklarder.git
cd hooklarder
cp .env.example .env
```

Set distinct passwords and API credentials, an encryption key, and your source definitions in `.env` using the
[installation guide](https://hooklarder.ahmershah.dev/docs/).
Start the stack with `docker compose up -d --build`.
Access your console at `http://localhost:3000/app/`. For Kubernetes, see the [Helm chart](charts/hooklarder/README.md).

## Architecture

```mermaid
flowchart LR
    Provider[Webhook provider] -->|Signed raw bytes| Intake[Intake]
    Intake -->|Durable write| Mongo[(MongoDB)]
    Mongo -->|Publish pending events| Courier[Courier]
    Courier <--> JetStream[(NATS JetStream)]
    Courier -->|Delivery and retry| Handler[Your handler]
    Courier -->|Update delivery history| Mongo
    Console[Web console] -->|Authenticated requests| API[API]
    API -->|Search and replay| Mongo
    API -->|Observe and compare| Schema[Schema inference]
    Schema -->|Versioned observations and alerts| Mongo
    Tekton[Tekton task] --> API
```

### Data model

Logical relationships across MongoDB collections. Delivery attempts are embedded in each delivery document.

```mermaid
erDiagram
    SOURCE_POLICY ||--o{ EVENT : governs
    EVENT ||--o{ DELIVERY : delivered_as
    EVENT ||--o{ EVENT_KEY : deduplicated_by
    EVENT ||--o{ DUPLICATE : matched_by
    EVENT ||--o| OBSERVATION : inspected_as
    BASELINE ||--o{ OBSERVATION : compared_with
    OBSERVATION ||--o| INSPECTION : reports
    BULK_REPLAY }o--o{ EVENT : snapshots
    EVENT {
        string _id PK
        string source
        date receivedAt
        binary body
        object encryption
    }
    DELIVERY {
        string _id PK
        string eventId FK
        string status
        array history
    }
    BASELINE {
        string _id PK
        string eventType
        number version
        string shape
    }
    OBSERVATION {
        string _id PK
        string baselineId FK
        number baselineVersion
        string status
    }
    BULK_REPLAY {
        string _id PK
        array eventIds
        string status
        number rate
    }
```

## The problem

A payment provider renames one field. Your handler throws, the provider retries for a while and then gives up. The
events are gone, and nobody can say when the format changed. Storing and retrying deliveries helps with outages, but
the first sign of a format change is still a broken handler.

## What makes it different

- Learns the shape of each event type and reports added, removed and retyped fields with the first event that differed
- Stores the exact body bytes and the headers, so a replay sends the same body the provider sent
- Accepts and stores first, then delivers, so an outage in your handler does not lose events
- Replays a filtered range to production, staging or a laptop, at a controlled rate
- A Tekton task replays real stored events against a new build before it ships

## Status

The [v1.0.5 release](https://github.com/ahmershahdev/hooklarder/releases/tag/v1.0.5) is published with verified
multi-architecture images, a signed offline archive, Helm OpenPGP provenance and native Tekton task signing.
It includes intake abuse protection, precompressed assets, a minimal Node.js runtime and public documentation.

The intake service now stores raw webhook bytes and headers in MongoDB before acknowledging receipt.
GitHub, generic, Stripe, Shopify and Standard Webhooks v1 HMAC signatures are verified before intake stores any data.
The courier delivers stored webhooks through NATS JetStream with bounded retries and a dead-letter list.
The authenticated API can replay an individual stored event. Docker Compose runs the receive, store, deliver
and replay services locally. The pure schema package infers and merges JSON shapes, including optional and nullable
fields and heterogeneous arrays, and classifies structural changes as compatible or breaking.
The API observes JSON events and maintains a versioned baseline for each source and event type.
Format-change alerts show the earliest matching observation and bounded before-and-after payload samples.
The tasks for each milestone are in [docs/roadmap.md](docs/roadmap.md).

| Milestone | Target | Result |
| --- | --- | --- |
| M1 MVP: receive, store, replay | 2027-10-24 | A GitHub webhook is stored, delivered, and replayed with the same body. |
| M2 Format change detection | 2027-11-07 | Know about a changed payload before the handler breaks. |
| M3 Sources, filters and bulk replay | 2027-11-21 | Recover from a bad day in minutes. |
| M4 Web app and Tekton task | 2027-12-05 | Daily use by developers and by pipelines. |
| M5 Packaging and v1.0.0 | 2027-12-19 | Someone else can install it from Artifact Hub. |
| M6 Coverage hardening | — | 100% per-file branch, statement, function and line coverage enforced in CI. |

## Security and reliability

| Area | Implemented controls |
| --- | --- |
| Authentication and CSRF | Hashed bearer-token comparison, OIDC roles, same-origin checks, session-bound CSRF tokens |
| Browser security | Per-response nonce CSP, encrypted session cookies and no-store private responses |
| Abuse protection | Request size, concurrency and rate limits; bounded retries and request deadlines |
| Injection protection | Typed MongoDB query filters, validated input and identifiers, payloads rendered as text |
| Data protection | AES-256-GCM encryption, raw-body HMAC verification, redaction and configurable retention |
| Concurrent operations | Deduplication, idempotent replay keys, version-checked baseline updates |
| Destination protection | DNS validation, blocked private and metadata addresses by default, redirects disabled |
| Release integrity | Signed images and packages, SBOMs, provenance and vulnerability scans |

See the [security policy](SECURITY.md) for reporting vulnerabilities and the configuration reference below
for operational limits, including handling arbitrary webhook content and controlling storage growth.

## Development

Install Node.js 24 and run:

```sh
npm ci --ignore-scripts
npx playwright install --only-shell chromium
npm run lint
npm run typecheck
npm test
npm run build
```

Run `npm run test:coverage` to measure branch, statement, function and line coverage for application TypeScript
sources, including files untouched by tests. Coverage combines Node.js tests and Chromium console tests.
CI runs this command with MongoDB and NATS and enforces 100% branch, statement, function, and line coverage
for each measured source file. For the full local gate, set `HOOKLARDER_TEST_MONGODB_URI` and
`HOOKLARDER_TEST_NATS_URL` to isolated test services. The coverage report is available under `coverage/`
and as a CI artifact.

Run `npm run test:browser` after building. The suite checks desktop and mobile keyboard navigation,
accessible control names and roles, WCAG contrast and other automated accessibility rules, and operator
and viewer access to the console using a local fixture API.

Run `npm run test:load` with Docker Compose to measure signed webhook intake and delivery throughput, latency
percentiles, and recovery after a courier outage. The benchmark creates an isolated Compose project and verifies
the exact received bytes and persisted delivery outcomes before reporting its measurements.
See [measured throughput, latency and recovery results](docs/performance.md).

### Intake

Set `MONGODB_URI` to your database connection string, optionally set `MONGODB_DATABASE` (default `hooklarder`),
and set `HOOKLARDER_SOURCES` to a JSON object mapping source identifiers to provider and signing secret:

```json
{
  "repository": { "provider": "github", "secret": "<signing-secret>" },
  "custom": { "provider": "generic", "secret": "<signing-secret>" }
}
```

The supported provider values also include `stripe`, `shopify` and `standard` (Standard Webhooks v1 HMAC).
Stripe and Standard Webhooks timestamp signatures must be within five minutes of the server clock.
For rotation, set the new `secret` and include up to five retiring keys in `previousSecrets`.
Standard Webhooks keys must be base64 encoded with the `whsec_` prefix.

Run `npm run build` and `npm run start:intake`. Set `INTAKE_PORT` to change the default port (3001).
Send POST requests to `/hooks/<source>`. The endpoint accepts up to 1 MiB of uncompressed data. GitHub uses
`X-Hub-Signature-256` and generic sources use `X-HookLarder-Signature`; both have the format `sha256=<hex digest>`.

Intake bounds concurrent requests (128 per process) and applies a per-peer rate limit (6,000 requests per minute)
before reading bodies. A global limit of four times the peer limit also applies. Configure
`HOOKLARDER_INTAKE_CONCURRENT` and `HOOKLARDER_INTAKE_REQUESTS_PER_MINUTE` for your workload.
Overload returns 429 or 503 with `Retry-After` so providers can retry. Forwarded IP headers are untrusted.
Use ingress limits and source retention to control distributed traffic and disk usage.
Webhook bytes are inert data and may contain arbitrary content, including malformed JSON. The console renders JSON as text.
There is no file-upload feature or malware scanner. Handlers processing file content must validate and scan it themselves.

### Courier

Run NATS with JetStream enabled. Set `NATS_URL`, the same MongoDB settings and the source configuration,
including a `target` URL for each source to deliver. A source can explicitly set `allowPrivate` to true
to deliver to a private address. By default the courier blocks private and metadata addresses.

Run `npm run start:courier` to publish and deliver stored events. Deliveries carry a stable
`X-HookLarder-Event-ID` and a delivery identifier. Failed attempts are retried after 1 second, 5 seconds,
30 seconds, 2 minutes and 10 minutes, then recorded as dead letters. List the latest 100 dead-letter records
with `npm run dead-letters`.

### Replay API

Set the MongoDB settings and a randomly generated URL-safe `HOOKLARDER_API_TOKEN` of 32 or more characters.
Run `npm run start:api` (port 3002 by default, configurable through `API_PORT`). Send a POST request to
`/api/events/<event-id>/replay` with `Authorization: Bearer <token>` and no body.
An optional `Idempotency-Key` header makes retries of the same replay request return the same delivery ID.
Use HTTPS when exposing the API through a reverse proxy.

### Docker Compose

Copy `.env.example` to `.env` and supply unique randomly generated URL-safe values for the MongoDB
administrator and application passwords, NATS password, and API token. Configure `HOOKLARDER_SOURCES`
as a JSON object with source signing secrets and handler destinations.

Run `docker compose up --build -d`. MongoDB and JetStream use persistent volumes and internal authentication.
Intake and the API bind to loopback ports 3001 and 3002 by default.
To stop the stack while keeping its data, run `docker compose down`.

The isolated recovery test environment generates its own credentials and exercises delivery and replay
while restarting every service. Five concurrent client containers also exercise signed intake, duplicate detection,
format changes, authorization, search, raw export, replay and bulk replay. Run it with `npm run test:compose`.

### Format baselines

The API scans stored events and learns a baseline for each source and event type. It uses provider event
headers or a JSON `type` field and records non-JSON events as uninspectable.

- `GET /api/baselines` lists baselines; `GET /api/baselines/<id>` returns a shape.
- `GET /api/baselines/<id>/observations` lists observations; append an event ID to retrieve its shape.
- `POST /api/baselines/<id>/approve/<event-id>` approves an observed shape.
- `POST /api/baselines/<id>/reset` lets a newly received event establish the next baseline.

Approve and reset require the current version in the `If-Match` header (for example, `"1"`) and no request body.
A stale version returns a conflict. All endpoints require the API bearer token.

### Format alerts

`GET /api/alerts` lists grouped format changes, with the earliest event, recurrence count, severity,
field paths and before-and-after samples. Observations that merely omit an allowed optional field or
variant do not create alerts. A maximum of 200 changed fields is included per alert.

### Event search

`GET /api/events` accepts optional `source`, `type`, `from`, `to`, `status`, `field` and `value` filters.
Use ISO timestamps and a JSON pointer for `field`, such as `/data/object/amount`. The paired `value`
may be a JSON scalar or a string. Results include the latest delivery status, event type, and body size.
Use `limit` (up to 100) and the returned `nextCursor` to page through events.

### Bulk replay

Create a preview with `POST /api/bulk-replays/preview` and event-search filters plus an optional
`rate` of 1 to 10 events per second. A preview snapshots up to 500 matching events without enqueueing them.
Start, pause or resume it with POST requests to `/api/bulk-replays/<id>/start`, `/pause` or `/resume`.
Pause stops new scheduling after any in-flight operation. Use `GET /api/bulk-replays/<id>` to see
scheduled and skipped events and the job status.

### Duplicate detection

Intake detects duplicate provider event IDs or, when absent, duplicate body hashes within each source.
Generic callers may supply an `X-HookLarder-Provider-Event-ID` header. Duplicates return the stored event ID
and `duplicate: true` after recording the dropped request. The original event remains immutable.
`GET /api/duplicates` lists dropped deliveries and their reason.

### Web console

The [public landing page and installation guide](https://hooklarder.ahmershah.dev/) are hosted on GitHub Pages.
Self-hosted installations also serve them at `/` and `/docs/`.
Public pages include canonical URLs, Open Graph and social metadata, JSON-LD software and breadcrumb schemas,
responsive layouts, a custom favicon, and a dedicated 404 page. The public site publishes
[sitemap.xml](https://hooklarder.ahmershah.dev/sitemap.xml), [robots.txt](https://hooklarder.ahmershah.dev/robots.txt),
[llms.txt](https://hooklarder.ahmershah.dev/llms.txt) and
[llms-full.txt](https://hooklarder.ahmershah.dev/llms-full.txt).
Private console pages are excluded from search indexing.
The Pages workflow reads the configured public URL and adapts asset paths, navigation and canonical metadata to it.
Docker Compose serves the console at `http://localhost:3000/app`. Connect using your configured API token.
Set `HOOKLARDER_WEB_ORIGIN` to the exact browser-facing origin if you change the port or deploy behind HTTPS.
For standalone serving, set `API_INTERNAL_URL` to the internal API origin, build, then run `npm run start:web`.
For development, run `npm run dev:web` with the internal API origin set.
The console displays stored events, source/type/status and advanced
filters, redacted payloads and delivery attempts, and lets you queue a single replay. The token is held in
memory for the current page session. Production serves a nonce-based CSP, same-origin API proxy with origin
checks and rate limits, noncached HTML and API responses, and immutable content-hashed assets.
Brotli and gzip variants of hashed scripts and styles are created at build time and negotiated with `Accept-Encoding`.
Format history displays observations against their original baseline versions, side-by-side structural differences,
recent alert samples, and version-checked approve/reset actions.

### OIDC sign-in

For production browser sign-in, configure an HTTPS `HOOKLARDER_WEB_ORIGIN` and register its
`/auth/callback` URL with an OIDC provider. Set `HOOKLARDER_OIDC_ISSUER`, `HOOKLARDER_OIDC_CLIENT_ID`
and `HOOKLARDER_OIDC_CLIENT_SECRET`. The client uses authorization code flow with PKCE and signed ID tokens.
Set `HOOKLARDER_OIDC_SCOPE` if your provider requires an additional role scope (default `openid`).
The top-level ID-token claim `roles` (configurable with `HOOKLARDER_OIDC_ROLE_CLAIM`) must include
`viewer` or `operator`. Token endpoint authentication defaults to `client_secret_basic`; set
`HOOKLARDER_OIDC_CLIENT_AUTH=client_secret_post` if your provider requires it.

Generate a separate base64 32-byte `HOOKLARDER_SESSION_KEY`. Set `HOOKLARDER_WEB_OPERATOR_TOKEN` to the
API operator token and `HOOKLARDER_WEB_VIEWER_TOKEN` to the distinct API viewer token. These credentials are
server-side only. Viewers can inspect events and format history. Operators can also replay and approve/reset
baselines. Encrypted HttpOnly Secure session cookies expire after at most 30 minutes and mutations require
a session-bound CSRF token and matching Origin. Sign-out clears the local session cookie. A copied cookie
remains valid until its short expiry; rotate the session key to invalidate all sessions. When OIDC is
unconfigured, the local console uses in-memory bearer authentication.

### Event details

`GET /api/events/<event-id>` returns event metadata, redacted JSON payload (when available),
and up to 100 recent deliveries with attempt history. It requires an API bearer token.
Optionally set a separate `HOOKLARDER_VIEWER_TOKEN` for read-only API access.
The API token remains an operator credential.

### Forward retained events to a local handler

Set `HOOKLARDER_API_URL` to the API origin and `HOOKLARDER_API_TOKEN` to an operator credential.
Build the project, then run:

```sh
npm run forward -- --port 8080 --source checkout --limit 10
npm run forward -- --port 8080 --path /webhook --event <event-id>
```

The command exports original unredacted bytes through the operator-only `POST /api/events/<id>/export`
endpoint and forwards them to the specified loopback port. Credentials and connection headers are removed.
The local command preserves stable event IDs, reports handler status, and exits nonzero on failed deliveries.
Local forwarding is for debugging and does not enqueue a centrally tracked replay. Use the API replay
endpoint for durable courier delivery. Run `npm run forward -- --help` for all supported filters.

### Replay a saved set

Create a bulk replay preview, then run `npm run replay:set -- --saved-set <preview-id>` with the operator API
URL and token set. A new run uses the preview's immutable event snapshot. Supply `--run-key` to reuse the
same run on retries. The command waits for all delivery outcomes and exits nonzero for an empty set,
expired events, handler errors (including unsuccessful attempts before a retry succeeds), or timeout.

For Tekton Pipelines v1, install the [replay task](tekton/hooklarder-replay/hooklarder-replay.yaml) in the namespace
where your pipeline runs. Create a Kubernetes Secret named `hooklarder-api` with an operator token
at key `token`. Reference the task from your pipeline or TaskRun, providing the HookLarder image,
internal API origin and saved set ID. For example, after building and loading the image into kind:

```yaml
apiVersion: tekton.dev/v1
kind: TaskRun
metadata:
  generateName: hooklarder-replay-
spec:
  timeout: 35m
  taskRef:
    name: hooklarder-replay
  params:
    - name: image
      value: hooklarder:local
    - name: api-url
      value: http://hooklarder-api:3002
    - name: saved-set-id
      value: YOUR_PREVIEW_ID
```

Use `kubectl create` to start the TaskRun. The TaskRun UID is the idempotency key, so retries of the
step reuse the run. Choose a TaskRun timeout longer than the command's `timeout-seconds` parameter
(default 1800). Run the task under a service account without Kubernetes API permissions.

### Destination protection

Courier accepts only HTTP and HTTPS destinations. It resolves and checks every returned
address before each attempt, connects to the checked address with the original Host and
TLS server name, and never follows redirects. Private and metadata addresses are blocked
unless the administrator explicitly sets `allowPrivate: true` for the source. DNS lookup
and HTTP requests have bounded deadlines.

### Source redaction

Set `redactFields` in each source configuration to a list of JSON pointers (for example
`["/customer/password", "/payment/card"]`). This masks overlapping alert samples and prevents searching their values.
Restart intake to update policy;
existing alerts are checked against the current policy at read time. Original bytes remain encrypted
and available for delivery until retention expires.

### Payload retention

Set `retentionDays` per source (1 to 3650 days) to expire bodies and headers after the
configured duration. The API periodically purges expired payloads and their alert
samples. Expired events cannot be replayed or searched. Metadata tombstones preserve
deduplication identity, delivery history and schema history. Sources without a retention
period retain payloads indefinitely. Backups have their own retention policy.

### Payload encryption

Set the same base64-encoded 32-byte `HOOKLARDER_ENCRYPTION_KEY` for intake, courier and API.
Newly stored raw bodies are encrypted with AES-256-GCM using unique nonces. Authentication binds the
ciphertext to its event ID and source. The original bytes are recovered for replay and format detection.
Historical plaintext events and samples are encrypted during service startup.
Preserve the encryption key when backing up stored events.

See the [backup, restore and upgrade guide](docs/backup-restore.md) and run `npm run test:backup` to rehearse
restoring both durable stores with fixture events.

## Kubernetes

The [Helm chart](charts/hooklarder/README.md) deploys the four services using existing MongoDB and NATS JetStream
instances and Kubernetes Secrets. It supports private ClusterIP services, optional TLS ingress and OIDC.
Install KEDA to enable courier autoscaling based on the JetStream consumer's queue depth.
Run the [kind format-change demo](docs/demo.md) to see detection and replay using a local simulated provider.

## Container image releases

The image workflow builds `linux/amd64` and `linux/arm64` from the pinned Node.js base image and includes an SPDX
SBOM and SLSA build provenance for each architecture. Release tags are promoted only after the manifest digest
has been signed and verified through Sigstore using the GitHub Actions OIDC identity. Verify a release by digest:

```sh
cosign verify ghcr.io/ahmershahdev/hooklarder@sha256:<digest> \
  --certificate-identity https://github.com/ahmershahdev/hooklarder/.github/workflows/images.yml@refs/tags/v<version> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Retrieve the digest and a platform-specific SBOM with `docker buildx imagetools inspect`.

The [verified candidate build](https://github.com/ahmershahdev/hooklarder/actions/runs/50325457827) published and
verified both architecture SBOMs, the source revision and the Sigstore signature for the digest
`sha256:6b0c3ed186ea09319950c20233312b963baaeaa99fd33311a56b8457dbf77619`.
The [v1.0.0 release build](https://github.com/ahmershahdev/hooklarder/actions/runs/50336431192) published the
verified, anonymously accessible image `ghcr.io/ahmershahdev/hooklarder:1.0.0` at digest
`sha256:2935016e4d56f6197cb5675982ecc9c51686ed2d25fb7dc606e8987e9ff86ea8`.
The [v1.0.1 tagged build](https://github.com/ahmershahdev/hooklarder/actions/runs/50347061733) also signs and
verifies the Helm chart and Tekton manifest using the same GitHub Actions OIDC identity.
The [v1.0.5 release image scan](https://github.com/ahmershahdev/hooklarder/actions/runs/50524100156) independently
checked both architectures for vulnerabilities. It reported zero high or critical findings and retained the full reports.
The verified [release build](https://github.com/ahmershahdev/hooklarder/actions/runs/50523700897) published image digest
`sha256:ee985486e42b5f4566763953de2d085786820159841adc85e8e3e46c6cd02020`.
If the GitHub Container Registry package is private, configure registry authentication or chart `imagePullSecrets`.
Release builds also produce a multi-architecture OCI archive, a Sigstore verification bundle and checksums for
installation in environments without registry access.

For the v1.0.5 archive, download `hooklarder-1.0.5.oci.tar`, its `.sigstore.json` bundle and checksums from the
[release page](https://github.com/ahmershahdev/hooklarder/releases/tag/v1.0.5). Verify and load the archive:

```sh
sha256sum -c hooklarder-1.0.5.checksums.sha256
cosign verify-blob --bundle hooklarder-1.0.5.oci.tar.sigstore.json \
  --certificate-identity https://github.com/ahmershahdev/hooklarder/.github/workflows/images.yml@refs/tags/v1.0.5 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com hooklarder-1.0.5.oci.tar
kind load image-archive hooklarder-1.0.5.oci.tar --name <cluster>
```

Use `image.repository=hooklarder`, `image.tag=1.0.5` and `image.pullPolicy=Never` in the Helm chart
for the loaded image.

## Stack

| Layer | Technology |
| --- | --- |
| Services | Node.js 24, TypeScript, NestJS 12 |
| Persistence and delivery | MongoDB, NATS JetStream |
| Web interface | React, Vite, Geist |
| Verification | Vitest, Playwright, axe-core |
| Infrastructure | Docker Compose, Helm, Kubernetes, KEDA, kind |
| CI and replay pipelines | GitHub Actions, Tekton |
| Supply-chain security | Sigstore, SPDX SBOM, SLSA provenance |

See the [changelog](CHANGELOG.md) and [security policy](SECURITY.md).

The versioned [Helm repository index](charts/repository/index.yaml) and
[Tekton task catalog](tekton/hooklarder-replay/README.md) are registered with
[Artifact Hub](https://artifacthub.io/packages/search?ts_query_web=hooklarder) and indexed as the
[Helm chart](https://artifacthub.io/packages/helm/hooklarder/hooklarder) and
[Tekton task](https://artifacthub.io/packages/tekton-task/hooklarder-tekton/hooklarder-replay).
The Helm repository URL is
`https://raw.githubusercontent.com/ahmershahdev/hooklarder/refs/heads/main/charts/repository`.
The Git-versioned Tekton tasks repository URL is `https://github.com/ahmershahdev/hooklarder/tekton`.
Both repositories display Verified Publisher status on Artifact Hub.
Both v1.0.5 packages display the Signed badge, backed by Helm OpenPGP provenance and Tekton Trusted Resources
signatures. The distinct package logos appear in their installation READMEs. The native Tekton header logo and
Official badge are pending [logo support](https://github.com/artifacthub/hub/issues/5005) and
[maintainer review](https://github.com/artifacthub/hub/issues/5004), respectively.
Both catalogs passed Artifact Hub CLI 1.26.0 metadata lint. Anonymous Helm repository access, chart download,
checksum verification and rendering succeeded using the public repository index.
See the [catalog registration and signature verification guide](docs/artifact-hub.md).

## Out of scope

Sending webhooks to your customers, payload transformation, workflow automation, a hosted service.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Report security problems as described in [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE).
