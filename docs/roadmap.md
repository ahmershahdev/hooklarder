# HookLarder roadmap

GitHub milestones use the same names and dates. A milestone is done when every item is ticked, CI is green on `main`
and the README describes what now works. Each item is one pull request, or several if it would pass the size limit.

## M1 MVP: receive, store, replay

Target: 2027-10-24. A GitHub webhook is stored, delivered, and replayed with the same body.

- [x] npm workspace skeleton with linting, type checks, tests and CI
- [x] Intake endpoint with size limits that stores raw bytes and headers
- [x] GitHub and generic HMAC signature checks on the raw body
- [x] Delivery through NATS JetStream with backoff and a dead-letter list
- [x] Replay one event through the API
- [x] Docker Compose setup and a test that kills each service mid-delivery

## M2 Format change detection

Target: 2027-11-07. Know about a changed payload before the handler breaks.

- [x] Infer the shape of an event type, with optional, nullable and array fields
- [x] Compare shapes and classify changes as compatible or breaking
- [x] Baseline per source and event type, with approve and reset
- [x] Alerts that show the changed field with a before and after sample
- [x] Accuracy tests on recorded provider payloads with known changes

## M3 Sources, filters and bulk replay

Target: 2027-11-21. Recover from a bad day in minutes.

- [x] Stripe, Shopify and Standard Webhooks signature checks, with secret rotation
- [x] Search by source, type, time, status and payload field
- [x] Bulk replay with a preview, rate limit, pause and resume
- [x] Duplicate detection with a clear record of what was dropped
- [x] Redaction, retention and encryption of stored payloads
- [x] Delivery address protection with tests for redirects and DNS changes

## M4 Web app and Tekton task

Target: 2027-12-05. Daily use by developers and by pipelines.

- [x] Event list and detail with payload view and delivery timeline
- [x] Format history page with differences side by side
- [x] OIDC sign-in with viewer and operator roles
- [x] Command that forwards events to a local port
- [x] Tekton task that replays a saved set and fails on handler errors
- [x] Keyboard, screen reader and contrast checks in the browser tests

## M5 Packaging and v1.0.0

Target: 2027-12-19. Someone else can install it from Artifact Hub.

- [x] Helm chart with a values schema and autoscaling on queue depth
- [x] Signed multi-arch images with an SBOM
- [x] Load test with published throughput, latency and recovery numbers
- [x] Backup, restore and upgrade guide
- [x] kind demo with a provider that changes its format
- [x] Artifact Hub listings and the v1.0.0 release
  - [x] Publish v1.0.0 and verify the public image, archive, Helm repository and Tekton catalog
  - [x] Register the validated Helm and Tekton catalogs in Artifact Hub

## M6 Coverage hardening

- [x] Measure coverage of all application TypeScript sources and enforce minimums in CI
- [ ] Cover untested configuration, validation, and error paths
- [ ] Cover storage and broker integration branches
- [ ] Cover web console state transitions and startup paths
  - [x] Collect real Chromium coverage for the console and format history
- [ ] Reach and enforce 100% branch, statement, function, and line coverage
