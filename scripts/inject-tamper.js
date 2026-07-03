require('dotenv').config();

const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.ADMIN_DATABASE_URL || process.env.DATABASE_URL,
});

async function main() {
  const seq = process.argv[2] || '1';
  const units = Number(process.argv[3] || '999999');

  if (!Number.isInteger(units) || units < 0) {
    throw new Error('units must be a non-negative integer');
  }

  const result = await pool.query(
    'UPDATE audit_log SET units = $1 WHERE seq = $2 RETURNING seq, event_id, units',
    [units, seq]
  );

  if (result.rows.length === 0) {
    throw new Error(`no audit_log row found for seq ${seq}`);
  }

  const row = result.rows[0];
  console.log(`tampered audit_log seq=${row.seq} event_id=${row.event_id} units=${row.units}`);
}

main()
  .catch((err) => {
    console.error('tamper injection failed:', err.message);
    process.exit(1);
  })
  .finally(() => pool.end());
