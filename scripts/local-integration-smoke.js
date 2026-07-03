require('dotenv').config();

const { execFile } = require('child_process');
const http = require('http');
const { Pool } = require('pg');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const ADMIN_URL = process.env.ADMIN_URL || 'http://localhost:3002';
const INGESTION_URL = process.env.INGESTION_URL || 'http://localhost:3001';
const DATABASE_URL = process.env.DATABASE_URL;
const VERIFIER_DSN = process.env.VERIFIER_DSN || DATABASE_URL;
const AUDIT_HMAC_SECRET = process.env.AUDIT_HMAC_SECRET;
const REDIS_CONTAINER = process.env.REDIS_CONTAINER || 'metering_phase1_fresh-redis-1';

if (!DATABASE_URL || !AUDIT_HMAC_SECRET) {
  throw new Error('DATABASE_URL and AUDIT_HMAC_SECRET are required');
}

const pool = new Pool({ connectionString: DATABASE_URL });

function request(method, url, body, headers = {}) {
  const target = new URL(url);
  const payload = body ? JSON.stringify(body) : null;

  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: target.pathname + target.search,
      method,
      headers: {
        ...headers,
        ...(payload ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        } : {}),
      },
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = data ? JSON.parse(data) : null;
        } catch {
          parsed = data;
        }
        resolve({ status: res.statusCode, body: parsed, headers: res.headers });
      });
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitFor(fn, label, timeoutMs = 15000) {
  const start = Date.now();
  let last;

  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  throw new Error(`timed out waiting for ${label}`);
}

async function redis(args) {
  const { stdout } = await execFileAsync('docker', ['exec', REDIS_CONTAINER, 'redis-cli', ...args]);
  return stdout.trim();
}

async function runVerifier() {
  const { stdout } = await execFileAsync(
    'go',
    ['run', '.', '--dsn', VERIFIER_DSN, '--secret', AUDIT_HMAC_SECRET],
    {
      cwd: 'verifier',
      env: { ...process.env, GOCACHE: process.env.GOCACHE || '/private/tmp/metering-go-build' },
    }
  );
  return stdout.trim();
}

function monthBounds(date) {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
  return { start: start.toISOString(), end: end.toISOString() };
}

async function main() {
  const stamp = Date.now();
  const email = `smoke-${stamp}@example.com`;
  const occurred = new Date().toISOString();
  const month = occurred.slice(0, 7);
  const { start, end } = monthBounds(new Date(occurred));

  console.log('local integration smoke starting');

  const created = await request('POST', `${ADMIN_URL}/customers`, {
    name: `Smoke Tenant ${stamp}`,
    email,
    plan: 'smoke',
    quota_limit: 100000,
    billing_rate: 0.01,
  });

  if (created.status !== 201) {
    throw new Error(`create customer failed: ${created.status} ${JSON.stringify(created.body)}`);
  }

  const customerId = created.body.id;
  const apiKey = created.body.api_key;
  console.log(`created customer ${customerId}`);

  const event = await request('POST', `${INGESTION_URL}/events`, {
    event_type: 'api_call',
    units: 7,
    occurred_at: occurred,
    metadata: {
      endpoint: '/v1/integration-smoke',
      region: 'us-east-1',
    },
  }, {
    Authorization: `Bearer ${apiKey}`,
    'Idempotency-Key': `smoke-${stamp}`,
  });

  if (event.status !== 202) {
    throw new Error(`ingestion failed: ${event.status} ${JSON.stringify(event.body)}`);
  }

  const eventId = event.body.event_id;
  console.log(`queued event ${eventId}`);

  await waitFor(async () => {
    const result = await pool.query('SELECT id FROM usage_events WHERE id = $1', [eventId]);
    return result.rows.length > 0;
  }, 'usage_events row');

  await waitFor(async () => {
    const result = await pool.query('SELECT event_id FROM audit_log WHERE event_id = $1', [eventId]);
    return result.rows.length > 0;
  }, 'audit_log row');

  const hll = await redis(['PFCOUNT', `hll:${customerId}:${month}`]);
  if (Number(hll) < 1) throw new Error(`expected HLL count >= 1, got ${hll}`);
  console.log(`redis hll count ${hll}`);

  const verifier = await runVerifier();
  if (!verifier.startsWith('OK')) throw new Error(`verifier failed: ${verifier}`);
  console.log(verifier);

  const billing = await request('POST', `${ADMIN_URL}/billing/close`, {
    customer_id: customerId,
    period_start: start,
    period_end: end,
  });

  if (billing.status !== 202) {
    throw new Error(`billing trigger failed: ${billing.status} ${JSON.stringify(billing.body)}`);
  }

  const invoice = await waitFor(async () => {
    const result = await pool.query(
      `SELECT i.id, i.total_units, i.total_amount, i.s3_key
         FROM invoices i
         JOIN billing_periods bp ON bp.id = i.billing_period_id
        WHERE i.customer_id = $1
          AND bp.period_start = $2`,
      [customerId, start]
    );
    return result.rows[0] || null;
  }, 'invoice row', 20000);

  if (Number(invoice.total_units) !== 7) {
    throw new Error(`expected invoice total_units=7, got ${invoice.total_units}`);
  }
  if (Number(invoice.total_amount) !== 0.07) {
    throw new Error(`expected invoice total_amount=0.07, got ${invoice.total_amount}`);
  }

  console.log(`invoice ${invoice.id} total_units=${invoice.total_units} total_amount=${invoice.total_amount}`);
  console.log(`s3_key ${invoice.s3_key}`);
  console.log('local integration smoke passed');
}

main()
  .catch((err) => {
    console.error('local integration smoke failed:', err.message);
    process.exit(1);
  })
  .finally(() => pool.end());
