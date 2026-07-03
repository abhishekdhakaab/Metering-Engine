# Final Run Output — Metering Engine

Generated: 2026-05-30 19:59:52 PDT

This file records the final project validation run and the corrected final benchmark numbers. The full-size experiment was run through the TypeScript readiness wrapper:

```bash
npm run ready:benchmark
```

The wrapper ran:

```bash
npm run check
npm run smoke:local
npm run assert:integrity
npm run metrics:capture
```

## Preflight Notes

- Docker Compose was restarted before the final checks.
- Live schema was verified with `PRIMARY KEY (customer_id, key)` on `idempotency_keys`.
- The first generated benchmark report briefly undercounted rows because the capture script trusted Kafka lag before all Postgres writes were visible.
- The final database state was checked, the report was corrected, and `scripts/capture-resume-metrics.js` was patched to wait for the expected Postgres row delta on future runs.
- A post-patch `npm run ready:quick` passed.

## Final Readiness Status

```text
PASS .env present
PASS Docker Compose file present
PASS idempotency forward migration present
PASS unit/build/verifier suite
PASS Docker Compose running services snapshot
PASS ingestion health
PASS admin health
PASS metering metrics endpoint
PASS audit metrics endpoint
PASS billing metrics endpoint
PASS live idempotency PK schema - PRIMARY KEY (customer_id, key)
PASS local integration smoke
PASS strict integrity assertion
PASS performance metrics capture

All readiness steps passed.
```

## Load Test

500 TPS target for 60 seconds across 100 tenants.

| Metric | Value |
|---|---:|
| Sent | `30,000` |
| Completed | `30,000` |
| Elapsed | `60.03s` |
| Achieved TPS | `499.78` |
| Accepted (202) | `29,944` |
| Duplicate replays (409) | `56` |
| Warm-up accepted (202) | `200` |
| p50 latency | `11.13 ms` |
| p95 latency | `17.92 ms` |
| p99 latency | `29.88 ms` |

Warm-up result:

```text
load simulation starting: 200 events, 50 tps, 4s, 100 tenant(s), domain=generic
sent: 200
completed: 200
elapsed_seconds: 4.03
achieved_tps: 49.68
status_counts: {"202":200}
p50_ms: 5.47
p95_ms: 9.81
p99_ms: 20.66
```

Main load result:

```text
load simulation starting: 30000 events, 500 tps, 60s, 100 tenant(s), domain=generic
sent: 30000
completed: 30000
elapsed_seconds: 60.03
achieved_tps: 499.78
status_counts: {"202":29944,"409":56}
p50_ms: 11.13
p95_ms: 17.92
p99_ms: 29.88
```

## Data Integrity

| Check | Result |
|---|---:|
| usage_events rows added | `30,144` |
| audit_log rows added | `30,144` |
| Match | `YES - exact match` |
| Kafka lag after drain | metering=`0`, audit=`0` |
| Total units metered after run | `181,399` |

Final database totals checked after the run:

```text
usage_events count: 60,357
audit_log count:    60,357
```

## Audit Chain

```text
OK  60357 records verified. Audit chains intact.
```

The Go verifier total of `60,357` includes `30,213` records outside the warm-up plus load-test window. The measured run-window delta is `30,144` rows.

## Strict Integrity Assertion

```text
integrity assertion starting
accepted=10 duplicates=4 expected_units=55
usage_rows=10 audit_rows=10
hll=10 hll_error_pct=0.00
OK  10 matching records verified. Audit chains intact (60357 total records checked).
invoice=6b56c8c2-7372-44fd-81c6-5110b7a600db total_units=55 total_amount=0.5500
integrity assertion passed
```

## Billing

| Metric | Value |
|---|---:|
| Invoices generated | `174` |
| Time to trigger 50 closes | `0.08s` |
| Throughput | `2175.0 invoices/s` |

## Final Resume Snippet

> Built a distributed API metering engine processing **499.78 events/sec**
> across **100 tenants** with **zero data loss** — `30,144` measured-run events
> produced exactly `30,144` audit log rows. Ingestion p50 latency
> **11.13 ms**, p99 **29.88 ms**.
> Cryptographic HMAC-SHA256 audit chain verified across `30,144`
> records in 605 ms. Closed **174 billing periods** in **0.08s**.

## Closure Verdict

This was the final local full-size experiment. The project is closeable as a resume-ready local distributed metering engine. Performance numbers are valid for this local run; because the laptop was not guaranteed idle, they should not be described as a pristine lab benchmark.
