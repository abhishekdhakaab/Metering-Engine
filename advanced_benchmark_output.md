# Advanced Benchmark Output — Metering Engine

Generated: 2026-05-30 21:17 PDT

This was a larger local stress benchmark on a MacBook M1 Pro with 32GB RAM. It used a fresh 100-tenant high-quota cohort so quota policy would not cap the run.

```text
Cohort label: adv-20260531032334-
Keys file: .local/adv-20260531032334-keys.json
Quota per tenant: 1,000,000,000 units
Initial rows before advanced run: usage=60,357 audit=60,357
```

## Executive Summary

| Result | Value |
|---|---:|
| Practical clean HTTP accept stage | `~2,000 TPS` |
| Best achieved TPS | `1,998.23` |
| Best clean-stage p95 | `57.62 ms` |
| Best clean-stage p99 | `391.32 ms` |
| Saturation target tested | `3,000 TPS` |
| Saturation achieved TPS | `1,202.72` |
| Saturation p99 | `15,018.41 ms` |
| Total accepted events across advanced stages | `359,378` |
| Advanced usage_events rows | `359,378` |
| Advanced audit_log rows | `359,378` |
| Final row match | `YES - exact match` |
| Final total database rows | `419,735 usage == 419,735 audit` |
| Final Go verifier | `OK - 419,735 records verified` |

## Stage Results

| Stage | Target TPS | Achieved TPS | Sent | 202 | 409 | Errors | p50 | p95 | p99 | Interpretation |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| stage-1-1k-tps | 1,000 | `999.13` | `60,000` | `59,966` | `34` | `0` | `17.96 ms` | `32.71 ms` | `75.93 ms` | Clean accept path; durable rows fully caught up before next stage. |
| stage-2-2k-tps | 2,000 | `1,998.23` | `120,000` | `119,894` | `106` | `0` | `33.02 ms` | `57.62 ms` | `391.32 ms` | Accept path held near 2k TPS; durable audit/Postgres drain lagged behind. |
| stage-3-3k-tps | 3,000 | `1,202.72` | `180,000` | `179,518` | `147` | `335` | `460.43 ms` | `616.09 ms` | `15,018.41 ms` | Saturation/overload point; target could not be sustained. |

The planned 5k target was intentionally skipped after the 3k stage saturated. At 3k target, achieved throughput dropped, p99 jumped to ~15 seconds, and request errors appeared, so a 5k stage would mostly measure overload rather than a useful capacity ceiling.

## Raw Stage Output

### Stage 1 — 1k TPS

```text
load simulation starting: 60000 events, 1000 tps, 60s, 100 tenant(s), domain=generic

Simulation complete
sent: 60000
completed: 60000
elapsed_seconds: 60.05
achieved_tps: 999.13
status_counts: {"202":59966,"409":34}
p50_ms: 17.96
p95_ms: 32.71
p99_ms: 75.93
```

### Stage 2 — 2k TPS

```text
load simulation starting: 120000 events, 2000 tps, 60s, 100 tenant(s), domain=generic

Simulation complete
sent: 120000
completed: 120000
elapsed_seconds: 60.05
achieved_tps: 1998.23
status_counts: {"202":119894,"409":106}
p50_ms: 33.02
p95_ms: 57.62
p99_ms: 391.32
```

### Stage 3 — 3k TPS Saturation

```text
load simulation starting: 180000 events, 3000 tps, 60s, 100 tenant(s), domain=generic

Simulation complete
sent: 180000
completed: 180000
elapsed_seconds: 149.66
achieved_tps: 1202.72
status_counts: {"0":335,"202":179518,"409":147}
p50_ms: 460.43
p95_ms: 616.09
p99_ms: 15018.41
```

## Durable Persistence Results

All accepted advanced-stage events eventually persisted exactly once in both durable tables:

```text
advanced_usage_events: 359,378
advanced_audit_log:    359,378
advanced_units:        1,077,679
```

Final database totals:

```text
usage_events count: 419,735
audit_log count:    419,735
total_units:        1,259,078
```

The advanced cohort full-drain checkpoint was reached at `21:16:45 PDT`:

```text
359378/359378
```

## Audit Verification

```text
OK  419735 records verified. Audit chains intact.
```

Verifier timing:

```text
0.70s user 0.21s system 70% cpu 1.298 total
```

## System Interpretation

- The ingestion/API accept path can sustain roughly `2,000 TPS` locally with p95 under `60 ms`.
- At `3,000 TPS` target, the local stack saturates: achieved throughput drops to about `1,200 TPS`, p99 jumps to roughly `15s`, and request errors appear.
- The audit/Postgres durable persistence path is the bottleneck under overload. It continues draining exactly, but far behind the HTTP accept path.
- Reliability held: after extended drain, `usage_events` and `audit_log` matched exactly for all `359,378` accepted advanced events.
- Kafka lag alone was not sufficient as a drain signal during overload because the workers can still have large in-process work. The benchmark report relies on final Postgres row counts for the durable result.

## Resume-Safe Wording

> Benchmarked a local Docker Compose deployment on a MacBook M1 Pro, sustaining **~2,000 accepted events/sec** across **100 tenants** with p95 **57.62 ms** and p99 **391.32 ms**. Pushed the system to a **3,000 TPS saturation test**, identifying the audit/Postgres persistence path as the bottleneck. After extended drain, **359,378 accepted advanced-test events** produced exactly **359,378 usage rows** and **359,378 audit rows**; the Go verifier validated **419,735 tamper-evident audit records** intact.

## Caveat

These are local-machine numbers, not cloud lab numbers. Laptop background activity, Docker Desktop resource allocation, and the single-worker Compose topology affect the ceiling. The strongest claim is the measured local saturation behavior and the exact durable row match after drain.
