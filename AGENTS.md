# AGENTS.md: HookLarder

Brief for coding agents and contributors. Read it before any work. The README is the public summary and
`docs/roadmap.md` holds the tasks.

## What we are building

Keeps every incoming webhook, warns when its format changes, and replays it on demand.

A payment provider renames one field. Your handler throws, the provider retries for a while and then gives up. The
events are gone, and nobody can say when the format changed. Storing and retrying deliveries helps with outages, but
the first sign of a format change is still a broken handler.

## Design

- Services: `intake` (verify and store only), `courier` (deliver and retry), `api`, `web`. Shared code in `packages/`
- Intake answers success only after the event is durably stored. If storage is down, return an error so the provider
  retries
- Keep the raw body as bytes. Verify signatures on those bytes before any parsing, with a constant-time comparison
- Delivery is at least once. Every delivery carries a stable event id so handlers can drop repeats
- Duplicates are detected by provider event id, with a body hash as the fallback
- `schema` is a pure package: payload in, shape out; two shapes in, differences out
- A replay is a new delivery linked to the original event. Stored events never change
- Block delivery to private and metadata addresses unless the administrator allows them
- Field redaction and retention are set per source

## Stack

Node.js 24, TypeScript, NestJS 12, MongoDB, NATS JetStream, React, Vite, Vitest, Playwright, Helm, Tekton, kind,
GitHub Actions.

Out of scope: sending webhooks to your customers, payload transformation, workflow automation, a hosted service.

## How to work

1. Take the first open item in the current milestone in `docs/roadmap.md`. Do not start a later milestone early.
2. Check the current docs and stable versions of every library and Kubernetes API you touch. Do not rely on memory.
3. Create a branch from an up-to-date `main`: `feat/`, `fix/`, `docs/`, `test/`, `ci/` or `chore/` plus a short name.
4. Write the change and its tests, then run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build`.
5. Open a pull request, tick the roadmap item in it, and update the README if behaviour changed.

## Rules

- Every commit reaches `main` through a pull request. Never push to `main`. Squash merge only, linear history, threads
  resolved.
- Keep pull requests small to medium: one roadmap item, at most 400 changed lines. Keep each commit to one coherent
  change of at most 250 lines. Lock files and generated files do not count. CI enforces both limits.
- Split a larger item into several pull requests that each leave `main` working.
- Commit subjects are short and imperative, at most 72 characters, with no full stop. No `Co-Authored-By` lines and no
  tool attribution lines.
- No redundant comments. Comment only a non-obvious reason or constraint, never what the code already says. No
  commented-out code, banner comments or TODO notes; use an issue.
- Every behaviour change ships with tests. A bug fix starts with a test that fails.
- Tests never call a real external service. Use containers, kind or small fixtures.
- Add a dependency only when it saves real work, and say why in the pull request.
- Grant the least permission that works, and explain each new permission in the pull request.
- No secrets, tokens, real customer data or personal notes in the repository.
- Claim only what works. Do not describe a planned feature as finished.
- Do not open issues, pull requests or comments on any upstream project unless the owner asks for that exact action.
