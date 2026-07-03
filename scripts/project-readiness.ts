import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { spawnSync } from 'node:child_process';

type StepResult = {
  name: string;
  status: 'pass' | 'fail' | 'skip';
  detail?: string;
};

const args = new Set(process.argv.slice(2));
const RUN_LIVE = args.has('--live');
const RUN_BENCHMARK = args.has('--benchmark');
const QUICK = args.has('--quick');
const PROJECT = 'metering_phase1_fresh';
const ROOT = process.cwd();

function log(message: string) {
  console.log(message);
}

function runCommand(name: string, command: string, options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): StepResult {
  log(`\n-- ${name}`);
  log(`$ ${command}`);

  const result = spawnSync(command, {
    cwd: options.cwd || ROOT,
    env: { ...process.env, ...options.env },
    shell: true,
    stdio: 'inherit',
  });

  if (result.status === 0) {
    return { name, status: 'pass' };
  }

  return {
    name,
    status: 'fail',
    detail: `command exited with ${result.status ?? 'unknown status'}`,
  };
}

function checkFile(name: string, path: string): StepResult {
  const ok = existsSync(path);
  return {
    name,
    status: ok ? 'pass' : 'fail',
    detail: ok ? path : `missing ${path}`,
  };
}

function dockerAvailable(): boolean {
  const result = spawnSync('docker', ['info'], { stdio: 'ignore' });
  return result.status === 0;
}

function httpGet(url: string, timeoutMs = 5000): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'GET', timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode || 0, body }));
    });

    req.on('timeout', () => {
      req.destroy(new Error(`timeout after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.end();
  });
}

async function checkHealth(name: string, url: string, expected = '"status":"ok"'): Promise<StepResult> {
  try {
    const res = await httpGet(url);
    const ok = res.statusCode >= 200 && res.statusCode < 300 && res.body.includes(expected);
    return {
      name,
      status: ok ? 'pass' : 'fail',
      detail: `${res.statusCode} ${res.body.trim()}`,
    };
  } catch (err: any) {
    return { name, status: 'fail', detail: err.message };
  }
}

async function checkMetrics(name: string, url: string, metricName: string): Promise<StepResult> {
  try {
    const res = await httpGet(url);
    const ok = res.statusCode === 200;
    const foundMetric = res.body.includes(metricName);
    return {
      name,
      status: ok ? 'pass' : 'fail',
      detail: ok
        ? foundMetric
          ? `endpoint reachable; found ${metricName}`
          : `endpoint reachable; ${metricName} not emitted yet`
        : `${res.statusCode}; missing ${metricName}`,
    };
  } catch (err: any) {
    return { name, status: 'fail', detail: err.message };
  }
}

function checkIdempotencyPk(): StepResult {
  if (!dockerAvailable()) {
    return { name: 'live idempotency PK schema', status: 'skip', detail: 'Docker is not running' };
  }

  const sql = [
    "SELECT pg_get_constraintdef(oid)",
    "FROM pg_constraint",
    "WHERE conrelid = 'idempotency_keys'::regclass AND contype = 'p';",
  ].join(' ');

  const result = spawnSync(
    `docker-compose -p ${PROJECT} exec -T postgres psql -U postgres -d metering -tAc "${sql}"`,
    { cwd: ROOT, shell: true, encoding: 'utf8' }
  );

  if (result.status !== 0) {
    return {
      name: 'live idempotency PK schema',
      status: 'fail',
      detail: (result.stderr || result.stdout || '').trim() || `command exited with ${result.status}`,
    };
  }

  const def = result.stdout.trim();
  return {
    name: 'live idempotency PK schema',
    status: def === 'PRIMARY KEY (customer_id, key)' ? 'pass' : 'fail',
    detail: def,
  };
}

async function main() {
  const results: StepResult[] = [];

  log('Project readiness preflight');
  log(`Mode: ${QUICK ? 'quick mock checks' : 'full local checks'}${RUN_LIVE ? ' + live smoke' : ''}${RUN_BENCHMARK ? ' + benchmark' : ''}`);
  log('Benchmark is opt-in only; default checks avoid performance scoring.');

  results.push(checkFile('.env present', '.env'));
  results.push(checkFile('Docker Compose file present', 'docker-compose.yml'));
  results.push(checkFile('idempotency forward migration present', 'infrastructure/postgres/migrations/010_idempotency_key_customer_scope.sql'));

  if (QUICK) {
    results.push(runCommand('ingestion mock tests', 'npm test --prefix services/ingestion -- --runInBand'));
    results.push(runCommand('metering worker mock tests', 'npm test --prefix services/metering-worker -- --runInBand'));
    results.push(runCommand('Admin API TypeScript build', 'npm run build --prefix services/admin-api'));
  } else {
    results.push(runCommand('unit/build/verifier suite', 'npm run check'));
  }

  if (dockerAvailable()) {
    results.push(runCommand('Docker Compose running services snapshot', `docker-compose -p ${PROJECT} ps`));
    results.push(await checkHealth('ingestion health', 'http://localhost:3001/health'));
    results.push(await checkHealth('admin health', 'http://localhost:3002/health'));
    results.push(await checkMetrics('metering metrics endpoint', 'http://localhost:9101/metrics', 'metering_kafka_consumer_lag'));
    results.push(await checkMetrics('audit metrics endpoint', 'http://localhost:9102/metrics', 'audit_chain_length_total'));
    results.push(await checkMetrics('billing metrics endpoint', 'http://localhost:9103/metrics', 'billing_aggregation_duration_ms'));
    results.push(checkIdempotencyPk());
  } else {
    results.push({ name: 'live Docker checks', status: 'skip', detail: 'Docker is not running' });
  }

  if (RUN_LIVE) {
    results.push(runCommand('local integration smoke', 'npm run smoke:local'));
    results.push(runCommand('strict integrity assertion', 'npm run assert:integrity'));
  }

  if (RUN_BENCHMARK) {
    results.push(runCommand('performance metrics capture', 'npm run metrics:capture'));
  }

  const failed = results.filter((result) => result.status === 'fail');
  const skipped = results.filter((result) => result.status === 'skip');

  log('\nReadiness summary');
  for (const result of results) {
    const marker = result.status === 'pass' ? 'PASS' : result.status === 'skip' ? 'SKIP' : 'FAIL';
    log(`${marker} ${result.name}${result.detail ? ` - ${result.detail}` : ''}`);
  }

  if (failed.length > 0) {
    log(`\n${failed.length} readiness step(s) failed.`);
    process.exit(1);
  }

  if (skipped.length > 0) {
    log(`\nCompleted with ${skipped.length} skipped step(s).`);
  } else {
    log('\nAll readiness steps passed.');
  }
}

main().catch((err) => {
  console.error('readiness preflight failed:', err.message);
  process.exit(1);
});
