require('dotenv').config();

const { execFile } = require('child_process');
const http = require('http');
const { Pool } = require('pg');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const DATABASE_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.ADMIN_URL || 'http://localhost:3002';
const INGESTION_URL = process.env.INGESTION_URL || 'http://localhost:3001';
const METERING_METRICS_URL = process.env.METERING_METRICS_URL || 'http://localhost:9101/metrics';
const AUDIT_METRICS_URL = process.env.AUDIT_METRICS_URL || 'http://localhost:9102/metrics';
const BILLING_METRICS_URL = process.env.BILLING_METRICS_URL || 'http://localhost:9103/metrics';
const AUDIT_HMAC_SECRET = process.env.AUDIT_HMAC_SECRET;
const VERIFIER_DSN = process.env.VERIFIER_DSN || DATABASE_URL;
const VERIFIER_BIN = process.env.VERIFIER_BIN || '/private/tmp/metering-verifier-report';
const REDIS_CONTAINER = process.env.REDIS_CONTAINER || 'metering_phase1_fresh-redis-1';

if (!DATABASE_URL || !AUDIT_HMAC_SECRET) {
  throw new Error('DATABASE_URL and AUDIT_HMAC_SECRET are required');
}

const pool = new Pool({ connectionString: DATABASE_URL });

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx === -1 ? fallback : process.argv[idx + 1];
}

function get(url) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      method: 'GET',
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.end();
  });
}

function parseMetrics(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([^{\s]+)(\{[^}]*\})?\s+(-?\d+(?:\.\d+)?)$/);
    if (!match) continue;
    const name = match[1] + (match[2] || '');
    out[name] = Number(match[3]);
  }
  return out;
}

function value(metrics, name) {
  return metrics[name] || 0;
}

function bucketLe(metrics, name, le) {
  return value(metrics, `${name}_bucket{le="${le}"}`);
}

function bucketP99(metrics, name, buckets) {
  // Histograms expose bucket bounds, so the percentile is an upper bound.
  const count = value(metrics, `${name}_count`);
  if (!count) return null;

  const target = count * 0.99;
  for (const bucket of buckets) {
    if (bucketLe(metrics, name, bucket) >= target) return bucket;
  }
  return '+Inf';
}

async function redis(args) {
  const { stdout } = await execFileAsync('docker', ['exec', REDIS_CONTAINER, 'redis-cli', ...args]);
  return stdout.trim();
}

async function runVerifier() {
  await execFileAsync(
    'go',
    ['build', '-o', VERIFIER_BIN, '.'],
    {
      cwd: 'verifier',
      env: { ...process.env, GOCACHE: process.env.GOCACHE || '/private/tmp/metering-go-build' },
    }
  );

  const started = Date.now();
  const { stdout } = await execFileAsync(VERIFIER_BIN, [
    '--dsn',
    VERIFIER_DSN,
    '--secret',
    AUDIT_HMAC_SECRET,
  ]);
  return { output: stdout.trim(), duration_ms: Date.now() - started };
}

async function dbCounts() {
  const result = await pool.query(`
    SELECT 'customers' AS metric, count(*)::text AS value FROM customers
    UNION ALL SELECT 'usage_events', count(*)::text FROM usage_events
    UNION ALL SELECT 'audit_log', count(*)::text FROM audit_log
    UNION ALL SELECT 'invoices', count(*)::text FROM invoices
    UNION ALL SELECT 'invoice_line_items', count(*)::text FROM invoice_line_items
  `);

  return Object.fromEntries(result.rows.map((row) => [row.metric, Number(row.value)]));
}

async function customerStats(customerId) {
  if (!customerId) return null;

  const usage = await pool.query(
    `SELECT count(*) AS usage_rows, coalesce(sum(units), 0) AS total_units
       FROM usage_events
      WHERE customer_id = $1`,
    [customerId]
  );
  const audit = await pool.query(
    `SELECT count(*) AS audit_rows, count(distinct event_id) AS distinct_audit_events
       FROM audit_log
      WHERE customer_id = $1`,
    [customerId]
  );

  const monthResult = await pool.query(
    `SELECT to_char(date_trunc('month', max(occurred_at)) AT TIME ZONE 'UTC', 'YYYY-MM') AS month
       FROM usage_events
      WHERE customer_id = $1`,
    [customerId]
  );

  const month = monthResult.rows[0]?.month;
  const hll = month ? Number(await redis(['PFCOUNT', `hll:${customerId}:${month}`])) : 0;
  const unitValues = await redis(['HVALS', `quota_units:${customerId}`]);
  const quotaUnits = unitValues
    ? unitValues.split(/\s+/).filter(Boolean).reduce((sum, value) => sum + Number(value), 0)
    : 0;

  // HLL is expected to be approximate; Postgres remains the comparison baseline.
  const exactEvents = Number(usage.rows[0].usage_rows);
  const hllErrorPct = exactEvents === 0 ? 0 : Math.abs(hll - exactEvents) / exactEvents * 100;

  return {
    customer_id: customerId,
    month,
    usage_rows: exactEvents,
    audit_rows: Number(audit.rows[0].audit_rows),
    distinct_audit_events: Number(audit.rows[0].distinct_audit_events),
    total_units: Number(usage.rows[0].total_units),
    redis_quota_units: quotaUnits,
    hll_estimate: hll,
    hll_error_pct: Number(hllErrorPct.toFixed(2)),
  };
}

async function main() {
  const customerId = arg('customer-id');

  const [ingestion, metering, audit, billing, counts, verifier, customer] = await Promise.all([
    get(`${INGESTION_URL}/metrics`).then(parseMetrics),
    get(METERING_METRICS_URL).then(parseMetrics),
    get(AUDIT_METRICS_URL).then(parseMetrics),
    get(BILLING_METRICS_URL).then(parseMetrics),
    dbCounts(),
    runVerifier(),
    customerStats(customerId),
  ]);

  const report = {
    generated_at: new Date().toISOString(),
    database: counts,
    ingestion: {
      total_requests: value(ingestion, 'ingestion_request_duration_ms_count'),
      accepted: value(ingestion, 'ingestion_requests_total{status_code="202"}'),
      duplicates: value(ingestion, 'ingestion_requests_total{status_code="409"}'),
      request_avg_ms: Number((value(ingestion, 'ingestion_request_duration_ms_sum') / Math.max(1, value(ingestion, 'ingestion_request_duration_ms_count'))).toFixed(2)),
      request_p99_bucket_ms: bucketP99(ingestion, 'ingestion_request_duration_ms', ['5', '10', '20', '50', '100', '250']),
      kafka_publish_p99_bucket_ms: bucketP99(ingestion, 'ingestion_kafka_publish_duration_ms', ['5', '10', '20', '50', '100', '250']),
    },
    metering: {
      events_processed: value(metering, 'metering_events_processed_total'),
      consumer_lag: value(metering, 'metering_kafka_consumer_lag'),
      processing_p99_bucket_ms: bucketP99(metering, 'metering_processing_duration_ms', ['5', '10', '20', '30', '50', '100']),
      redis_update_p99_bucket_ms: bucketP99(metering, 'metering_redis_bucket_update_duration_ms', ['1', '2', '5', '10', '25', '50'])
        || bucketP99(metering, 'metering_redis_zincrby_duration_ms', ['1', '2', '5', '10', '25', '50']),
    },
    audit: {
      records_written: value(audit, 'audit_records_written_total'),
      chain_length: value(audit, 'audit_chain_length_total'),
      consumer_lag: value(audit, 'audit_kafka_consumer_lag'),
      hmac_p99_bucket_ms: bucketP99(audit, 'audit_hmac_compute_duration_ms', ['0.5', '1', '2', '5', '10']),
      insert_p99_bucket_ms: bucketP99(audit, 'audit_insert_duration_ms', ['10', '20', '50', '100', '250']),
    },
    billing: {
      periods_closed: value(billing, 'billing_periods_closed_total'),
      periods_skipped: value(billing, 'billing_periods_skipped_total'),
      events_aggregated: value(billing, 'billing_events_aggregated_total'),
      aggregation_avg_ms: Number((value(billing, 'billing_aggregation_duration_ms_sum') / Math.max(1, value(billing, 'billing_aggregation_duration_ms_count'))).toFixed(2)),
      s3_upload_avg_ms: Number((value(billing, 'billing_s3_upload_duration_ms_sum') / Math.max(1, value(billing, 'billing_s3_upload_duration_ms_count'))).toFixed(2)),
    },
    verifier: {
      output: verifier.output,
      duration_ms: verifier.duration_ms,
      approx_records_per_sec: Math.round(counts.audit_log / Math.max(0.001, verifier.duration_ms / 1000)),
    },
    customer,
  };

  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((err) => {
    console.error('benchmark report failed:', err.message);
    process.exit(1);
  })
  .finally(() => pool.end());
