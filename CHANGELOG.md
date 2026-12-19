# Changelog

## 1.0.5

- Give the Helm chart and Tekton replay task distinct package logos and center the package README headers.
- Retain signed package artifacts and published verification keys.

## 1.0.4

- Sign the `tekton.dev/v1` replay task using Tekton Trusted Resources and publish its verification key.
- Check the embedded signature against the official Tekton task checksum in CI and retain the release Sigstore signatures.

## 1.0.3

- Use a digest-pinned, shell-free Node.js 24 runtime on Debian to avoid architecture-specific BusyBox package lag.
- Scan both published image architectures independently and permit scanning a signed candidate before tagging a release.

## 1.0.2

The release candidate was superseded before publication because its ARM64 image still contained upstream BusyBox
vulnerabilities. Use 1.0.3 for the supported security release.

- Apply available Alpine security updates and remove unused package managers from the runtime image.
- Exercise five simultaneous container clients against the real service stack, including concurrent duplicate intake,
  idempotent replay, baseline approval, viewer access, payload export and cross-origin rejection.
- Add Helm OpenPGP provenance and publish the release-signing public key alongside Sigstore verification bundles.
- Refresh both Artifact Hub catalogs with the custom domain and package documentation.

## 1.0.1

- Publish the public product and installation pages free on GitHub Pages with a custom 404 page and published SEO URLs.
- Bound intake request rates and concurrent durable writes, and reject compressed request bodies before storage.
- Precompress immutable web scripts and styles using Brotli and gzip.
- Add WebP interface screenshots, architecture diagrams, a logical data model and repository wiki.
- Add Helm intake-limit settings with schema validation and screenshots and changelog links for both catalogs.

## 1.0.0

The [first stable release](https://github.com/ahmershahdev/hooklarder/releases/tag/v1.0.0) includes:

- Signature-verified webhook intake with durable storage, deduplication and encryption.
- NATS JetStream delivery with bounded retries, dead-letter history and stable event IDs.
- Payload shape inference, baseline approval and breaking format alerts.
- Filtered search, individual and bulk replay, source-based retention and redaction.
- Responsive console with token and OIDC authentication, viewer and operator roles.
- Docker Compose, Helm chart, Tekton task, multi-architecture signed images and offline archive.
- Measured load and recovery results, backup and restoration guides and automated browser checks.

See the [release notes and verification bundles](https://github.com/ahmershahdev/hooklarder/releases/tag/v1.0.0).
