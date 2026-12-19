# Load and recovery benchmark

## Reproduce

Run `npm run test:load` with Node.js 24, Docker and Compose. The script builds the application image, starts a
fresh isolated Compose project with one instance of each HookLarder service, MongoDB 8.0.40, NATS 2.15.4 and a
local handler, and cleans it up after the run. It sends 500 signed 311–313 byte JSON events at concurrency 16.
After the first batch is durably delivered, it kills the courier, accepts another 100 signed events while the
courier is stopped, restarts it and waits for persisted delivery completion.

Run `npm run test:load -- --stress` for the larger 64-client workload with 2,000 steady-state events
and 250 events during the courier outage. CI runs both profiles against isolated Compose projects.

The script compares every original body with the bytes received by the handler, checks stable event IDs, and
counts repeated deliveries. Intake latency measures the time from sending an event until receiving its accepted
event ID. Handler arrival latency includes queueing and network time. Intake throughput is the number of events
divided by the batch submission time. Delivery throughput divides by the time from batch start until the last
handler receipt. Recovery time includes the courier restart and verification of the final MongoDB delivery state.

## Measured results

The [GitHub Actions benchmark](https://github.com/ahmershahdev/hooklarder/actions/runs/50327403551) on
December 18, 2026 used an Ubuntu runner with 4 Docker CPUs, 15.61 GiB Docker memory and Docker 29.4.2.

| Measure | Result |
| --- | ---: |
| Intake throughput | 659.98 events/s |
| Intake latency p50 / p95 / p99 | 20.35 / 47.26 / 83.39 ms |
| Handler arrival throughput | 87.81 events/s |
| Handler arrival p50 / p95 / p99 | 2,807 / 4,896 / 4,941 ms |
| Events accepted with courier stopped | 100 / 100 |
| Recovery time after restarting courier | 2.23 s |
| Verified original delivery outcomes | 600 / 600 |
| Repeated handler requests observed | 0 |

The [December 19, 2026 stress run](https://github.com/ahmershahdev/hooklarder/actions/runs/50511609065)
used the minimal Debian-based runtime image and the same Docker runner resource class.

| Measure | Standard profile | Stress profile |
| --- | ---: | ---: |
| Concurrent clients | 16 | 64 |
| Steady-state events | 500 | 2,000 |
| Intake throughput | 827.13 events/s | 819.40 events/s |
| Intake latency p50 / p95 / p99 | 16.16 / 37.89 / 73.80 ms | 72.01 / 130.72 / 250.56 ms |
| Handler arrival throughput | 90.96 events/s | 85.01 events/s |
| Handler arrival p50 / p95 / p99 | 2,729 / 4,867 / 4,899 ms | 10,421 / 20,089 / 21,093 ms |
| Events accepted and delivered during recovery | 100 / 100 | 250 / 250 |
| Recovery time | 2.15 s | 4.33 s |
| Verified original delivery outcomes | 600 / 600 | 2,250 / 2,250 |
| Repeated handler requests observed | 0 | 0 |

Intake outpaces the single courier at both concurrency levels. The longer handler arrival times indicate
queue accumulation, so courier capacity and queue depth are useful scaling signals.

These measurements use synthetic small payloads, a local fast handler, and single-instance services. The
durable publisher scans its MongoDB outbox in batches, so handler arrival throughput differs from intake
throughput. Delivery remains at least once and the observed repeat count may vary across recovery runs.
