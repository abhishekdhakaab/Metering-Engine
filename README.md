# Distributed API Metering Engine

A multi-tenant usage metering and billing pipeline for API and LLM workloads. It accepts events quickly through Kafka, enforces rolling quotas in Redis, persists billing data in Postgres, and maintains a tamper-evident audit history verified by an independent Go CLI.

## What is interesting here

- At-least-once Kafka delivery with idempotent Redis and Postgres writes.
- Atomic quota updates through Redis Lua, including exact unit buckets and HyperLogLog estimates.
- HMAC-SHA256 audit chains split into deterministic shards for safe parallel processing.
- Audit and billable usage rows committed in the same database transaction.
- Generic API and token-based LLM metering behind one adapter contract.
- Replay-safe period closing, invoice generation, and S3-compatible archival.
- A small dashboard plus service-level health, lag, latency, and throughput metrics.

## Architecture

```text
                           +-------------------+
Client -> Ingestion API -> | Kafka: raw-events | -> Metering worker -> Redis quotas
                           +-------------------+
                                      |
                                      +----------> Audit worker -> Postgres
                                                               |    usage_events
                                                               |    audit_log
                                                               v
Admin API -> billing-triggers -> Billing worker -> invoices + S3/MinIO
    |
    +-> dashboard and audit verification    Go verifier -> Postgres (read-only)
```

The ingestion API authenticates a hashed Bearer key, checks the current quota, claims an idempotency key, and returns `202` after Kafka acknowledges the event. Metering and audit use separate consumer groups, so both receive every event. The audit worker holds a Redis lock per chain shard while it appends the next HMAC-linked row and its matching usage row.

## Stack

- Node.js 20, Express, KafkaJS, and ioredis
- TypeScript for the admin API and benchmark orchestration
- Go and pgx for independent audit verification
- PostgreSQL 16, Redis 7, Kafka, Zookeeper, and MinIO
- Docker Compose for the local distributed stack
- Jest and Node's built-in test runner

## Run locally

Prerequisites: Node.js 20+, Go 1.22+, Docker, and Docker Compose.

```bash
cp .env.example .env
```

Replace every `change-me` value. Generate the audit secret with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Install the host-side tools and service dependencies:

```bash
npm ci
npm ci --prefix services/ingestion
npm ci --prefix services/metering-worker
npm ci --prefix services/audit-worker
npm ci --prefix services/billing
npm ci --prefix services/admin-api
```

Start the stack and seed local tenants:

```bash
docker compose -p metering_phase1_fresh up -d --build
npm run seed
```

The seed command writes raw development keys to `.local/seed-keys.json`, which is ignored by Git. The database stores only SHA-256 key digests and short display prefixes.

Useful endpoints:

| Service | URL |
|---|---|
| Ingestion API | `http://localhost:3001` |
| Admin API | `http://localhost:3002` |
| Dashboard | `http://localhost:3003` |
| Metering metrics | `http://localhost:9101/metrics` |
| Audit metrics | `http://localhost:9102/metrics` |
| Billing metrics | `http://localhost:9103/metrics` |
| MinIO console | `http://localhost:9001` |

Send a generic event using a key from the local seed file:

```bash
curl -X POST http://localhost:3001/events \
  -H 'Authorization: Bearer <local-api-key>' \
  -H 'Idempotency-Key: demo-request-1' \
  -H 'Content-Type: application/json' \
  -d '{
    "event_type": "api_call",
    "units": 3,
    "occurred_at": "2026-07-03T12:00:00.000Z",
    "metadata": { "endpoint": "/v1/process" }
  }'
```

For LLM token metering, set `DOMAIN_ADAPTER=llm` in `.env`, rebuild the services, and send `model_id`, `prompt_tokens`, and `completion_tokens` instead.

## Validation

Run the complete static test and build suite:

```bash
npm run check
```

With the Compose stack running, exercise the real event path:

```bash
npm run smoke:local
npm run assert:integrity
```

The strict assertion creates a tenant, submits accepted events and duplicate retries, checks Redis and both durable tables, runs the Go verifier, then closes the same billing period twice to confirm that only one invoice exists.

The benchmark commands are intentionally separate from normal checks because host load affects tail latency:

```bash
npm run metrics:capture
npm run benchmark:advanced
```

## Results

Both retained reports come from a local Docker Compose deployment on a MacBook M1 Pro with 32 GB RAM. They measure different operating points rather than competing versions of the same run.

### Clean validation run

At a 500 TPS target for 60 seconds across 100 tenants:

| Metric | Result |
|---|---:|
| Achieved throughput | 499.78 events/s |
| p50 / p95 / p99 | 11.13 / 17.92 / 29.88 ms |
| Accepted load and warm-up events | 30,144 |
| `usage_events` / `audit_log` rows | 30,144 / 30,144 |
| Kafka lag after drain | 0 / 0 |
| Audit chain status | Intact |

See [final_run_output.md](final_run_output.md) for the full validation transcript.

### Capacity and saturation run

| Stage | Achieved throughput | p95 | p99 | Outcome |
|---|---:|---:|---:|---|
| 1,000 TPS target | 999.13 events/s | 32.71 ms | 75.93 ms | Clean |
| 2,000 TPS target | 1,998.23 events/s | 57.62 ms | 391.32 ms | Practical local ceiling |
| 3,000 TPS target | 1,202.72 events/s | 616.09 ms | 15,018.41 ms | Saturated; 335 request errors |

After the stress stages drained, all 359,378 accepted events appeared exactly once in both durable tables. The Go verifier validated the full 419,735-row audit history. The 3,000 TPS stage showed that Postgres-backed audit persistence, rather than HTTP acceptance, was the local bottleneck.

See [advanced_benchmark_output.md](advanced_benchmark_output.md) for stage output and methodology.

These are local-machine measurements, not production capacity claims. Docker allocation and background activity affect the ceiling, especially tail latency.

## Audit verification

The verifier reconstructs the canonical event bytes and validates both the stored HMAC and previous-hash link for every chain shard:

```bash
cd verifier
go run . --dsn "$DATABASE_URL" --secret "$AUDIT_HMAC_SECRET"
```

For a production deployment, use a read-only database role and provide secrets through a secret manager rather than command history.

## AWS smoke path

The optional AWS path publishes service images to ECR, tests invoice archival against S3, and can apply the schema to RDS. It deliberately avoids always-on EKS, MSK, and NAT Gateway costs. See [infrastructure/aws/README.md](infrastructure/aws/README.md).
