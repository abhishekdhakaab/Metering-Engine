const pool = require('./db/postgres');

async function getCustomer(customer_id) {
  const result = await pool.query(
    'SELECT id, billing_rate, currency FROM customers WHERE id = $1 AND is_active = true',
    [customer_id]
  );
  return result.rows[0] || null;
}

async function getBillingPeriod(customer_id, period_start, period_end) {
  // Upsert makes repeated close requests converge on the same billing period.
  const result = await pool.query(
    `INSERT INTO billing_periods (customer_id, period_start, period_end)
     VALUES ($1, $2, $3)
     ON CONFLICT (customer_id, period_start) DO UPDATE
       SET period_end = EXCLUDED.period_end
     RETURNING id, status`,
    [customer_id, period_start, period_end]
  );
  return result.rows[0];
}

async function closePeriod(period_id) {
  const result = await pool.query(
    `UPDATE billing_periods
        SET status = 'closed', closed_at = COALESCE(closed_at, now())
      WHERE id = $1 AND status = 'open'
      RETURNING id`,
    [period_id]
  );
  return result.rows.length > 0;
}

async function aggregateUsage(customer_id, period_start, period_end, adapter = 'generic') {
  // LLM invoices group by model; generic invoices group by event type.
  const rateExpr = adapter === 'llm'
    ? "COALESCE(metadata->>'model_id', event_type)"
    : 'event_type';

  const result = await pool.query(
    `SELECT ${rateExpr} AS rate_key, SUM(units)::bigint AS total_units
       FROM usage_events
      WHERE customer_id = $1
        AND occurred_at >= $2
        AND occurred_at < $3
      GROUP BY rate_key
      ORDER BY rate_key`,
    [customer_id, period_start, period_end]
  );
  return result.rows.map((row) => ({
    rate_key: row.rate_key,
    total_units: Number(row.total_units),
  }));
}

async function getRates(adapter, customer, rateKeys) {
  // Generic customers carry one rate, while model rates live in the shared table.
  if (adapter !== 'llm') {
    const rates = {};
    for (const key of rateKeys) rates[key] = Number(customer.billing_rate);
    return rates;
  }

  const result = await pool.query(
    'SELECT rate_key, rate FROM rate_table WHERE rate_key = ANY($1) AND is_active = true',
    [rateKeys]
  );

  const rates = {};
  for (const row of result.rows) rates[row.rate_key] = Number(row.rate);
  return rates;
}

module.exports = {
  aggregateUsage,
  closePeriod,
  getBillingPeriod,
  getCustomer,
  getRates,
};
