const fs = require('fs');
const http = require('http');
const https = require('https');

function arg(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx === -1 ? fallback : process.argv[idx + 1];
}

function numArg(name, fallback) {
  return Number(arg(name, fallback));
}

function loadTenants() {
  const file = arg('keys-file', null);
  const key = arg('api-key', null);

  if (file) {
    return JSON.parse(fs.readFileSync(file, 'utf8')).map((row) => ({
      customer_id: row.customer_id,
      key: row.key,
    }));
  }

  if (key) return [{ customer_id: 'single', key }];
  throw new Error('provide --keys-file <file> or --api-key <key>');
}

function buildSampler(tenants) {
  if (tenants.length === 1) return () => tenants[0];

  // Concentrating 60% of traffic on ten tenants creates a realistic hot set.
  const weights = tenants.map((_, i) => {
    if (tenants.length >= 10) return i < 10 ? 0.6 / 10 : 0.4 / (tenants.length - 10);
    return 1 / tenants.length;
  });

  const cumulative = [];
  let total = 0;
  for (const weight of weights) {
    total += weight;
    cumulative.push(total);
  }

  return () => {
    const r = Math.random() * total;
    const idx = cumulative.findIndex((value) => value >= r);
    return tenants[idx === -1 ? tenants.length - 1 : idx];
  };
}

function percentile(values, pct) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((pct / 100) * sorted.length));
  return Math.round(sorted[idx] * 100) / 100;
}

function makeBody(domain) {
  const occurred_at = new Date().toISOString();

  if (domain === 'llm') {
    const models = ['gpt-4o', 'gpt-4o-mini', 'claude-3-5-sonnet', 'llama-3-70b'];
    const prompt_tokens = 100 + Math.floor(Math.random() * 900);
    const completion_tokens = 50 + Math.floor(Math.random() * 450);
    return {
      model_id: models[Math.floor(Math.random() * models.length)],
      prompt_tokens,
      completion_tokens,
      latency_ms: 80 + Math.floor(Math.random() * 700),
      occurred_at,
    };
  }

  return {
    event_type: Math.random() < 0.85 ? 'api_call' : 'compute_unit',
    units: 1 + Math.floor(Math.random() * 5),
    occurred_at,
    metadata: {
      endpoint: '/v1/process',
      region: 'us-east-1',
      response_time_ms: 20 + Math.floor(Math.random() * 180),
    },
  };
}

function postJson(url, agent, tenant, body, idempotencyKey) {
  const started = process.hrtime.bigint();
  const data = JSON.stringify(body);
  const lib = url.protocol === 'https:' ? https : http;

  return new Promise((resolve) => {
    const req = lib.request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      agent,
      headers: {
        Authorization: `Bearer ${tenant.key}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        'Idempotency-Key': idempotencyKey,
      },
    }, (res) => {
      res.resume();
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        resolve({ status: res.statusCode, ms });
      });
    });

    // Transport failures are recorded as status 0 instead of aborting the run.
    req.on('error', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      resolve({ status: 0, ms });
    });

    req.write(data);
    req.end();
  });
}

async function main() {
  const url = new URL(arg('url', 'http://localhost:3001/events'));
  const tps = numArg('tps', 100);
  const duration = numArg('duration', 30);
  const concurrency = numArg('concurrency', 50);
  const duplicateRate = Number(arg('idempotency-rate', '0.05'));
  const domain = arg('domain', 'generic');
  const tenants = loadTenants();
  const sampleTenant = buildSampler(tenants);
  const total = tps * duration;
  const agent = url.protocol === 'https:'
    ? new https.Agent({ keepAlive: true, maxSockets: concurrency })
    : new http.Agent({ keepAlive: true, maxSockets: concurrency });

  let sent = 0;
  let completed = 0;
  let inFlight = 0;
  const latencies = [];
  const statusCounts = {};
  const idemKeys = [];
  const started = Date.now();

  console.log(`load simulation starting: ${total} events, ${tps} tps, ${duration}s, ${tenants.length} tenant(s), domain=${domain}`);

  await new Promise((resolve) => {
    const timer = setInterval(() => {
      const elapsed = (Date.now() - started) / 1000;
      const targetSent = Math.min(total, Math.floor(elapsed * tps));

      // Catch up to wall-clock pacing without exceeding the socket cap.
      while (sent < targetSent && inFlight < concurrency) {
        const tenant = sampleTenant();
        const duplicate = idemKeys.length > 0 && Math.random() < duplicateRate;
        const idemKey = duplicate
          ? idemKeys[Math.floor(Math.random() * idemKeys.length)]
          : `sim-${Date.now()}-${sent}-${Math.random().toString(16).slice(2)}`;

        if (!duplicate) idemKeys.push(idemKey);

        sent += 1;
        inFlight += 1;

        postJson(url, agent, tenant, makeBody(domain), idemKey)
          .then(({ status, ms }) => {
            latencies.push(ms);
            statusCounts[status] = (statusCounts[status] || 0) + 1;
          })
          .finally(() => {
            completed += 1;
            inFlight -= 1;
            if (completed === total) {
              clearInterval(timer);
              resolve();
            }
          });
      }

      if (sent === total && completed === total) {
        clearInterval(timer);
        resolve();
      }
    }, 50);
  });

  agent.destroy();

  const seconds = (Date.now() - started) / 1000;
  console.log('\nSimulation complete');
  console.log(`sent: ${sent}`);
  console.log(`completed: ${completed}`);
  console.log(`elapsed_seconds: ${seconds.toFixed(2)}`);
  console.log(`achieved_tps: ${(completed / seconds).toFixed(2)}`);
  console.log(`status_counts: ${JSON.stringify(statusCounts)}`);
  console.log(`p50_ms: ${percentile(latencies, 50)}`);
  console.log(`p95_ms: ${percentile(latencies, 95)}`);
  console.log(`p99_ms: ${percentile(latencies, 99)}`);
}

main().catch((err) => {
  console.error('simulation failed:', err.message);
  process.exit(1);
});
