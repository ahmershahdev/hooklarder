# HookLarder roadmap

GitHub milestones use the same names and dates. A milestone is done when every item is ticked, CI is green on `main`
and the README describes what now works. Each item is one pull request, or several if it would pass the size limit.

## M1 MVP: receive, store, replay

Target: 2027-10-24. A GitHub webhook is stored, delivered, and replayed with the same body.

- [ ] npm workspace skeleton with linting, type checks, tests and CI
- [ ] Intake endpoint with size limits that stores raw bytes and headers
- [ ] GitHub and generic HMAC signature checks on the raw body
- [ ] Delivery through NATS JetStream with backoff and a dead-letter list
- [ ] Replay one event through the API
- [ ] Docker Compose setup and a test that kills each service mid-delivery

## M2 Format change detection

Target: 2027-11-07. Know about a changed payload before the handler breaks.

- [ ] Infer the shape of an event type, with optional, nullable and array fields
- [ ] Compare shapes and classify changes as compatible or breaking
- [ ] Baseline per source and event type, with approve and reset
- [ ] Alerts that show the changed field with a before and after sample
- [ ] Accuracy tests on recorded provider payloads with known changes

## M3 Sources, filters and bulk replay

Target: 2027-11-21. Recover from a bad day in minutes.

- [ ] Stripe, Shopify and Standard Webhooks signature checks, with secret rotation
- [ ] Search by source, type, time, status and payload field
- [ ] Bulk replay with a preview, rate limit, pause and resume
- [ ] Duplicate detection with a clear record of what was dropped
- [ ] Redaction, retention and encryption of stored payloads
- [ ] Delivery address protection with tests for redirects and DNS changes

## M4 Web app and Tekton task

Target: 2027-12-05. Daily use by developers and by pipelines.

- [ ] Event list and detail with payload view and delivery timeline
- [ ] Format history page with differences side by side
- [ ] OIDC sign-in with viewer and operator roles
- [ ] Command that forwards events to a local port
- [ ] Tekton task that replays a saved set and fails on handler errors
- [ ] Keyboard, screen reader and contrast checks in the browser tests

## M5 Packaging and v1.0.0

Target: 2027-12-19. Someone else can install it from Artifact Hub.

- [ ] Helm chart with a values schema and autoscaling on queue depth
- [ ] Signed multi-arch images with an SBOM
- [ ] Load test with published throughput, latency and recovery numbers
- [ ] Backup, restore and upgrade guide
- [ ] kind demo with a provider that changes its format
- [ ] Artifact Hub listings and the v1.0.0 release
