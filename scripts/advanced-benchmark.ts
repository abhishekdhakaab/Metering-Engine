import 'dotenv/config';

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { Pool } from 'pg';

type Profile = {
  name: string;
  tps: number;
  duration: number;
  concurrency: number;
  duplicateRate: number;
};

type LoadResult = {
  sent: number;
  completed: number;
  elapsedSeconds: number;
  achievedTps: number;
  statusCounts: Record<string, number>;
  p50: number;
  p95: number;
  p99: number;
};

type Counts = {
  usage: number;
  audit: number;
  totalUnits: number;
};

type StageResult = Profile & {
  expectedAccepted: number;
  usageAdded: number;
  auditAdded: number;
  rowMatch: boolean;
  lag: { metering: number; audit: number };
  load: LoadResult;
};

const ROOT = process.cwd();
const INGEST_URL = process.env.INGEST_URL || 'http://localhost:3001';
const ADMIN_URL = process.env.ADMIN_URL || 'http://localhost:3002';
const DATABASE_URL = process.env.DATABASE_URL || process.env.ADMIN_DATABASE_URL;
const SECRET = process.env.AUDIT_HMAC_SECRET || '';
const pool = new Pool({ connectionString: DATABASE_URL });

const profiles: Profile[] = [
  { name: 'stage-1-1k-tps', tps: 1000, duration: 60, concurrency: 700, duplicateRate: 0.02 },
  { name: 'stage-2-2k-tps', tps: 2000, duration: 60, concurrency: 1200, duplicateRate: 0.02 },
  { name: 'stage-3-3k-tps', tps: 3000, duration: 60, concurrency: 1800, duplicateRate: 0.02 },
  { name: 'stage-4-5k-tps', tps: 5000, duration: 60, concurrency: 3000, duplicateRate: 0.02 },
];

function stamp() {
  return new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
}

function fmt(n: number) {
  return Number(n).toLocaleString();
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requireEnv() {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
  if (!SECRET) throw new Error('AUDIT_HMAC_SECRET is required');
}

function sha256(value: string) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function fetchText(url: string, timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if ((res.statusCode || 0) >= 400) {
          reject(new Error(`${url} returned ${res.statusCode}: ${body}`));
          return;
        }
        resolve(body);
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${url} timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
    req.end();
  });
}

async function assertHealth() {
  const [ingestion, admin] = await Promise.all([
    fetchText(`${INGEST_URL}/health`),
    fetchText(`${ADMIN_URL}/health`),
  ]);
  if (!ingestion.includes('"status":"ok"')) throw new Error(`ingestion unhealthy: ${ingestion}`);
  if (!admin.includes('"status":"ok"')) throw new Error(`admin unhealthy: ${admin}`);
}

function parseMetric(text: string, name: string) {
  const line = text.split('\n').find((row) => row.startsWith(`${name} `));
  if (!line) return -1;
  return Number(line.trim().split(/\s+/).at(-1));
}

async function getLag() {
  const [metering, audit] = await Promise.all([
    fetchText('http://localhost:9101/metrics').catch(() => ''),
    fetchText('http://localhost:9102/metrics').catch(() => ''),
  ]);
  return {
    metering: parseMetric(metering, 'metering_kafka_consumer_lag'),
    audit: parseMetric(audit, 'audit_kafka_consumer_lag'),
  };
}

async function waitForLagZero(maxWaitMs = 300_000) {
  const started = Date.now();
  let last = { metering: -1, audit: -1 };
  let zeroStreak = 0;

  process.stdout.write('Waiting for Kafka lag to drain...');
  while (Date.now() - started < maxWaitMs) {
    last = await getLag();
    // Consecutive zero samples guard against staggered partition updates.
    if (last.metering === 0 && last.audit === 0) {
      zeroStreak += 1;
      process.stdout.write(zeroStreak >= 2 ? ' drained.\n' : ' zero...');
      if (zeroStreak >= 2) return last;
    } else {
      zeroStreak = 0;
      process.stdout.write(` m=${last.metering} a=${last.audit}...`);
    }
    await sleep(5000);
  }

  process.stdout.write(' timed out.\n');
  return last;
}

async function getCounts(): Promise<Counts> {
  const [usage, audit, units] = await Promise.all([
    pool.query('SELECT COUNT(*) FROM usage_events'),
    pool.query('SELECT COUNT(*) FROM audit_log'),
    pool.query('SELECT COALESCE(SUM(units), 0) AS total FROM usage_events'),
  ]);
  return {
    usage: Number(usage.rows[0].count),
    audit: Number(audit.rows[0].count),
    totalUnits: Number(units.rows[0].total),
  };
}

async function waitForRows(baseline: Counts, expectedAccepted: number, maxWaitMs = 300_000) {
  const started = Date.now();
  let last = await getCounts();

  process.stdout.write(`Waiting for Postgres delta ${fmt(expectedAccepted)}...`);
  while (Date.now() - started < maxWaitMs) {
    last = await getCounts();
    const usageAdded = last.usage - baseline.usage;
    const auditAdded = last.audit - baseline.audit;
    // Postgres parity is authoritative; lag can hit zero while work is still in-process.
    if (usageAdded >= expectedAccepted && auditAdded >= expectedAccepted) {
      process.stdout.write(' reached.\n');
      return last;
    }

    process.stdout.write(` ${fmt(usageAdded)}/${fmt(auditAdded)}...`);
    await sleep(5000);
  }

  process.stdout.write(' timed out.\n');
  return last;
}

function parseLoadOutput(output: string): LoadResult {
  const statusMatch = output.match(/status_counts:\s+(\{[^\n]+\})/);
  return {
    sent: Number(output.match(/sent:\s+([0-9.]+)/)?.[1] || 0),
    completed: Number(output.match(/completed:\s+([0-9.]+)/)?.[1] || 0),
    elapsedSeconds: Number(output.match(/elapsed_seconds:\s+([0-9.]+)/)?.[1] || 0),
    achievedTps: Number(output.match(/achieved_tps:\s+([0-9.]+)/)?.[1] || 0),
    statusCounts: statusMatch ? JSON.parse(statusMatch[1]) : {},
    p50: Number(output.match(/p50_ms:\s+([0-9.]+)/)?.[1] || 0),
    p95: Number(output.match(/p95_ms:\s+([0-9.]+)/)?.[1] || 0),
    p99: Number(output.match(/p99_ms:\s+([0-9.]+)/)?.[1] || 0),
  };
}

async function runLoad(profile: Profile, keysFile: string): Promise<LoadResult> {
  const args = [
    'scripts/simulate-load.js',
    '--url', `${INGEST_URL}/events`,
    '--keys-file', keysFile,
    '--tps', String(profile.tps),
    '--duration', String(profile.duration),
    '--concurrency', String(profile.concurrency),
    '--idempotency-rate', String(profile.duplicateRate),
  ];

  console.log(`\n=== ${profile.name} ===`);
  console.log(`node ${args.join(' ')}`);

  return new Promise((resolve, reject) => {
    let output = '';
    const child = spawn('node', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stdout.write(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stderr.write(text);
    });
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`${profile.name} exited with ${code}`));
        return;
      }
      resolve(parseLoadOutput(output));
    });
  });
}

async function createCohort(label: string, keysFile: string) {
  // A fresh high-quota cohort prevents policy rejections from distorting capacity.
  const keys: Array<{ i: number; customer_id: string; key: string; plan: string; label: string }> = [];

  console.log(`Creating advanced benchmark cohort "${label}"...`);
  for (let i = 1; i <= 100; i += 1) {
    const raw = `mk_live_${crypto.randomBytes(16).toString('hex')}`;
    const keyPrefix = raw.slice(0, 10);
    const customer = await pool.query(
      `INSERT INTO customers
         (name, email, plan, quota_limit, quota_soft_pct, billing_rate)
       VALUES ($1, $2, 'advanced-benchmark', 1000000000, 95, 0.00000100)
       RETURNING id`,
      [`Advanced Benchmark ${label} ${i}`, `${label}${i}@example.com`]
    );

    const customerId = customer.rows[0].id;
    await pool.query(
      `INSERT INTO api_keys (customer_id, key_hash, key_prefix, name)
       VALUES ($1, $2, $3, $4)`,
      [customerId, sha256(raw), keyPrefix, `Advanced benchmark key ${i}`]
    );

    keys.push({ i, customer_id: customerId, key: raw, plan: 'advanced-benchmark', label });
  }

  fs.mkdirSync(path.dirname(keysFile), { recursive: true });
  fs.writeFileSync(keysFile, JSON.stringify(keys, null, 2));
  console.log(`Created ${keys.length} tenants. Keys file: ${keysFile}`);
}

function runVerifier() {
  // Verification runs against the final database, not just this cohort's rows.
  const started = Date.now();
  const result = spawnSync(
    './metering-verifier',
    ['--dsn', DATABASE_URL || '', '--secret', SECRET],
    { cwd: path.join(ROOT, 'verifier'), encoding: 'utf8' }
  );
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim();
  return {
    ok: result.status === 0,
    output,
    durationMs: Date.now() - started,
  };
}

function writeReport(params: {
  generatedAt: string;
  label: string;
  keysFile: string;
  before: Counts;
  after: Counts;
  stages: StageResult[];
  verifier: { ok: boolean; output: string; durationMs: number };
}) {
  const { generatedAt, label, keysFile, before, after, stages, verifier } = params;
  const totalExpected = stages.reduce((sum, stage) => sum + stage.expectedAccepted, 0);
  const totalUsageAdded = after.usage - before.usage;
  const totalAuditAdded = after.audit - before.audit;
  const bestStage = stages.reduce((best, stage) =>
    stage.load.achievedTps > best.load.achievedTps ? stage : best, stages[0]);

  const lines = [
    '# Advanced Benchmark Output — Metering Engine',
    '',
    `Generated: ${generatedAt}`,
    `Cohort label: \`${label}\``,
    `Keys file: \`${keysFile}\``,
    '',
    '## Summary',
    '',
    '| Metric | Value |',
    '|---|---:|',
    `| Peak achieved TPS | \`${bestStage.load.achievedTps}\` |`,
    `| Peak stage | \`${bestStage.name}\` |`,
    `| Total accepted events across stages | \`${fmt(totalExpected)}\` |`,
    `| usage_events rows added | \`${fmt(totalUsageAdded)}\` |`,
    `| audit_log rows added | \`${fmt(totalAuditAdded)}\` |`,
    `| Row match | \`${totalUsageAdded === totalAuditAdded ? 'YES' : 'NO'}\` |`,
    `| Total units after run | \`${fmt(after.totalUnits)}\` |`,
    `| Go verifier | \`${verifier.ok ? 'PASS' : 'FAIL'}\` |`,
    `| Go verifier duration | \`${verifier.durationMs} ms\` |`,
    '',
    '## Stage Results',
    '',
    '| Stage | Target TPS | Achieved TPS | Duration | Completed | 202 | 409 | Other | p50 | p95 | p99 | Rows Added | Lag After Drain |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...stages.map((stage) => {
      const accepted = stage.load.statusCounts['202'] || 0;
      const duplicates = stage.load.statusCounts['409'] || 0;
      const other = Object.entries(stage.load.statusCounts)
        .filter(([code]) => code !== '202' && code !== '409')
        .reduce((sum, [, count]) => sum + count, 0);
      return `| ${stage.name} | ${stage.tps} | ${stage.load.achievedTps} | ${stage.duration}s | ${fmt(stage.load.completed)} | ${fmt(accepted)} | ${fmt(duplicates)} | ${fmt(other)} | ${stage.load.p50} ms | ${stage.load.p95} ms | ${stage.load.p99} ms | ${fmt(stage.usageAdded)}/${fmt(stage.auditAdded)} | m=${stage.lag.metering}, a=${stage.lag.audit} |`;
    }),
    '',
    '## Verifier Output',
    '',
    '```text',
    verifier.output,
    '```',
    '',
    '## Notes',
    '',
    '- This is a local Docker Compose benchmark on a MacBook M1 Pro with 32GB RAM.',
    '- The cohort quota was raised to 1,000,000,000 units per tenant so quota policy would not cap the stress test.',
    '- Duplicate HTTP 409s are intentional idempotency replays from the load generator.',
    '- Rows are counted after Kafka lag drains and after Postgres reaches the expected accepted-event delta.',
    '- These are local machine numbers; background laptop activity can still affect tail latency.',
    '',
  ];

  fs.writeFileSync('advanced_benchmark_output.md', `${lines.join('\n')}\n`);
}

async function main() {
  requireEnv();
  await assertHealth();

  const runStamp = stamp();
  const label = `adv-${runStamp}-`;
  const keysFile = `.local/${label}keys.json`;
  await createCohort(label, keysFile);

  const before = await getCounts();
  console.log(`Baseline rows: usage=${fmt(before.usage)} audit=${fmt(before.audit)}`);

  const stages: StageResult[] = [];
  for (const profile of profiles) {
    const stageBefore = await getCounts();
    const load = await runLoad(profile, keysFile);
    const expectedAccepted = load.statusCounts['202'] || 0;
    const lag = await waitForLagZero();
    const stageAfter = await waitForRows(stageBefore, expectedAccepted);
    const usageAdded = stageAfter.usage - stageBefore.usage;
    const auditAdded = stageAfter.audit - stageBefore.audit;

    stages.push({
      ...profile,
      load,
      expectedAccepted,
      usageAdded,
      auditAdded,
      rowMatch: usageAdded === auditAdded,
      lag,
    });
  }

  const after = await getCounts();
  console.log('\nRunning full Go verifier...');
  const verifier = runVerifier();
  console.log(verifier.output);

  const generatedAt = new Date().toISOString();
  writeReport({ generatedAt, label, keysFile, before, after, stages, verifier });
  console.log('\nAdvanced benchmark report written to advanced_benchmark_output.md');

  await pool.end();
  if (!verifier.ok) process.exit(1);
}

main().catch(async (err) => {
  console.error('advanced benchmark failed:', err.message);
  await pool.end().catch(() => {});
  process.exit(1);
});
