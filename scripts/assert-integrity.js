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
        resolve({ status: res.statusCode, body: parsed });
      });
    });

    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitFor(fn, label, timeoutMs = 20000) {
  // Workers are asynchronous, so assertions poll durable state instead of sleeping blindly.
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

async function runVerifier(customerId) {
  const { stdout } = await execFileAsync(
    'go',
    ['run', '.', '--dsn', VERIFIER_DSN, '--secret', AUDIT_HMAC_SECRET, '--customer-id', customerId],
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
  return { start: start.toISOString(), end: end.toISOString(), month: start.toISOString().slice(0, 7) };
}

async function countRows(customerId) {
  const usage = await pool.query(
    'SELECT count(*) AS rows, coalesce(sum(units), 0) AS units FROM usage_events WHERE customer_id = $1',
    [customerId]
  );
  const audit = await pool.query(
    'SELECT count(*) AS rows, count(distinct event_id) AS distinct_events FROM audit_log WHERE customer_id = $1',
    [customerId]
  );
  return {
    usage_rows: Number(usage.rows[0].rows),
    usage_units: Number(usage.rows[0].units),
    audit_rows: Number(audit.rows[0].rows),
    audit_distinct_events: Number(audit.rows[0].distinct_events),
  };
}

async function invoiceRows(customerId, periodStart) {
  const result = await pool.query(
    `SELECT i.id, i.total_units, i.total_amount, i.s3_key, count(li.id) AS line_items
       FROM invoices i
       JOIN billing_periods bp ON bp.id = i.billing_period_id
       LEFT JOIN invoice_line_items li ON li.invoice_id = i.id
      WHERE i.customer_id = $1
        AND bp.period_start = $2
      GROUP BY i.id
      ORDER BY i.generated_at DESC`,
    [customerId, periodStart]
  );
  return result.rows;
}

async function main() {
  const stamp = Date.now();
  const occurred = new Date();
  const { start, end, month } = monthBounds(occurred);

  console.log('integrity assertion starting');

  const created = await request('POST', `${ADMIN_URL}/customers`, {
    name: `Integrity Tenant ${stamp}`,
    email: `integrity-${stamp}@example.com`,
    plan: 'integrity',
    quota_limit: 100000,
    billing_rate: 0.01,
  });

  if (created.status !== 201) {
    throw new Error(`create customer failed: ${created.status} ${JSON.stringify(created.body)}`);
  }

  const customerId = created.body.id;
  const apiKey = created.body.api_key;
  console.log(`created customer ${customerId}`);

  const accepted = [];
  const duplicates = [];
  const units = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  for (let i = 0; i < units.length; i += 1) {
    const idempotencyKey = `integrity-${stamp}-${i}`;
    const body = {
      event_type: i % 2 === 0 ? 'api_call' : 'compute_unit',
      units: units[i],
      occurred_at: occurred.toISOString(),
      metadata: {
        endpoint: '/v1/integrity',
        attempt: i,
      },
    };

    const first = await request('POST', `${INGESTION_URL}/events`, body, {
      Authorization: `Bearer ${apiKey}`,
      'Idempotency-Key': idempotencyKey,
    });

    if (first.status !== 202) {
      throw new Error(`expected 202 for event ${i}, got ${first.status} ${JSON.stringify(first.body)}`);
    }
    accepted.push({ event_id: first.body.event_id, units: units[i] });

    // Reuse a subset of keys to prove retries return the original event ID.
    if (i % 3 === 0) {
      const duplicate = await request('POST', `${INGESTION_URL}/events`, body, {
        Authorization: `Bearer ${apiKey}`,
        'Idempotency-Key': idempotencyKey,
      });
      if (duplicate.status !== 409 || duplicate.body.event_id !== first.body.event_id) {
        throw new Error(`expected duplicate 409 for event ${i}, got ${duplicate.status} ${JSON.stringify(duplicate.body)}`);
      }
      duplicates.push(duplicate.body.event_id);
    }
  }

  const expectedUnits = accepted.reduce((sum, row) => sum + row.units, 0);
  console.log(`accepted=${accepted.length} duplicates=${duplicates.length} expected_units=${expectedUnits}`);

  const counts = await waitFor(async () => {
    const rowCounts = await countRows(customerId);
    return rowCounts.usage_rows === accepted.length && rowCounts.audit_rows === accepted.length
      ? rowCounts
      : null;
  }, 'usage/audit rows');

  if (counts.usage_units !== expectedUnits) {
    throw new Error(`expected usage_units=${expectedUnits}, got ${counts.usage_units}`);
  }
  if (counts.audit_distinct_events !== accepted.length) {
    throw new Error(`expected distinct audit events=${accepted.length}, got ${counts.audit_distinct_events}`);
  }

  const hll = Number(await redis(['PFCOUNT', `hll:${customerId}:${month}`]));
  const hllErrorPct = Math.abs(hll - accepted.length) / accepted.length * 100;
  if (hllErrorPct > 1.5) {
    throw new Error(`expected HLL delta <=1.5%, got ${hllErrorPct.toFixed(2)}%`);
  }

  const verifier = await runVerifier(customerId);
  if (!verifier.startsWith('OK')) throw new Error(`verifier failed: ${verifier}`);

  const firstClose = await request('POST', `${ADMIN_URL}/billing/close`, {
    customer_id: customerId,
    period_start: start,
    period_end: end,
  });
  if (firstClose.status !== 202) {
    throw new Error(`first billing close failed: ${firstClose.status} ${JSON.stringify(firstClose.body)}`);
  }

  const invoice = await waitFor(async () => {
    const rows = await invoiceRows(customerId, start);
    return rows.length === 1 ? rows[0] : null;
  }, 'first invoice');

  if (Number(invoice.total_units) !== expectedUnits) {
    throw new Error(`expected invoice total_units=${expectedUnits}, got ${invoice.total_units}`);
  }
  if (Number(invoice.line_items) < 1) {
    throw new Error('expected at least one invoice line item');
  }

  // A second close must converge on the first invoice after Kafka redelivery.
  const secondClose = await request('POST', `${ADMIN_URL}/billing/close`, {
    customer_id: customerId,
    period_start: start,
    period_end: end,
  });
  if (secondClose.status !== 202) {
    throw new Error(`second billing close failed: ${secondClose.status} ${JSON.stringify(secondClose.body)}`);
  }

  await new Promise((resolve) => setTimeout(resolve, 1000));
  const invoices = await invoiceRows(customerId, start);
  if (invoices.length !== 1) {
    throw new Error(`expected exactly one invoice after double close, got ${invoices.length}`);
  }

  console.log(`usage_rows=${counts.usage_rows} audit_rows=${counts.audit_rows}`);
  console.log(`hll=${hll} hll_error_pct=${hllErrorPct.toFixed(2)}`);
  console.log(verifier);
  console.log(`invoice=${invoice.id} total_units=${invoice.total_units} total_amount=${invoice.total_amount}`);
  console.log('integrity assertion passed');
}

main()
  .catch((err) => {
    console.error('integrity assertion failed:', err.message);
    process.exit(1);
  })
  .finally(() => pool.end());
