require('dotenv').config();

const { Pool }  = require('pg');
const crypto    = require('crypto');
const fs        = require('fs');
const path      = require('path');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const keysOut = process.argv.includes('--keys-out')
  ? process.argv[process.argv.indexOf('--keys-out') + 1]
  : null;
const label = process.argv.includes('--label')
  ? process.argv[process.argv.indexOf('--label') + 1]
  : 'tenant';

const plans = [
  { plan: 'starter',    quota: 100_000,    rate: '0.00001000' },
  { plan: 'growth',     quota: 1_000_000,  rate: '0.00000800' },
  { plan: 'enterprise', quota: 10_000_000, rate: '0.00000500' },
];

const llmRates = [
  ['gpt-4o', '0.00000500', 'GPT-4o blended token rate'],
  ['gpt-4o-mini', '0.00000060', 'GPT-4o mini blended token rate'],
  ['claude-3-5-sonnet', '0.00000400', 'Claude Sonnet blended token rate'],
  ['llama-3-70b', '0.00000090', 'Llama 3 70B blended token rate'],
];

async function seed() {
  const keys = [];

  console.log(`Seeding 100 tenants with label "${label}"...`);

  for (let i = 1; i <= 100; i++) {
    const tier = plans[i % plans.length];

    const raw    = `mk_live_${crypto.randomBytes(16).toString('hex')}`;
    const hash   = crypto.createHash('sha256').update(raw).digest('hex');
    const prefix = raw.slice(0, 10);

    const result = await pool.query(
      `INSERT INTO customers (name, email, plan, quota_limit, billing_rate)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (email) DO NOTHING
       RETURNING id`,
      [
        `${label === 'tenant' ? 'Tenant' : label} ${i}`,
        `${label}${i}@example.com`,
        tier.plan,
        tier.quota,
        tier.rate,
      ]
    );

    if (result.rows.length === 0) {
      console.log(`  tenant ${i} already exists, skipping`);
      continue;
    }

    const customer_id = result.rows[0].id;

    await pool.query(
      `INSERT INTO api_keys (customer_id, key_hash, key_prefix, name)
       VALUES ($1, $2, $3, $4)`,
      [customer_id, hash, prefix, `Default key for Tenant ${i}`]
    );

    keys.push({ i, customer_id, key: raw, plan: tier.plan, label });
  }

  for (const [rateKey, rate, description] of llmRates) {
    await pool.query(
      `INSERT INTO rate_table (rate_key, rate, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (rate_key) DO UPDATE
         SET rate = EXCLUDED.rate,
             description = EXCLUDED.description,
             is_active = true,
             updated_at = now()`,
      [rateKey, rate, description]
    );
  }

  console.log(`\nDone. ${keys.length} tenants created. ${llmRates.length} LLM rates upserted.\n`);
  console.log('='.repeat(70));
  console.log('SAVE THESE API KEYS — they are not stored anywhere else.');
  console.log('='.repeat(70));
  for (const k of keys) {
    console.log(`Tenant ${String(k.i).padStart(3)} | ${k.plan.padEnd(10)} | ${k.customer_id} | ${k.key}`);
  }

  if (keysOut && keys.length > 0) {
    const file = path.resolve(keysOut);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(keys, null, 2));
    console.log(`\nWrote local-only API key file: ${file}`);
  }

  await pool.end();
}

seed().catch((err) => {
  console.error('seed failed:', err.message);
  process.exit(1);
});
