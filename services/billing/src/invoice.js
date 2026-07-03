function roundMoney(value) {
  // Four decimals preserve small usage charges without leaking float noise.
  return Math.round(value * 10000) / 10000;
}

function buildInvoice({ customer, period, usage, rates }) {
  const line_items = usage.map((item) => {
    const unit_rate = rates[item.rate_key];
    if (unit_rate === undefined) {
      throw new Error(`missing rate for ${item.rate_key}`);
    }

    const line_total = roundMoney(item.total_units * unit_rate);
    return {
      rate_key: item.rate_key,
      units: item.total_units,
      unit_rate,
      line_total,
    };
  });

  const total_units = line_items.reduce((sum, item) => sum + item.units, 0);
  const total_amount = roundMoney(
    line_items.reduce((sum, item) => sum + item.line_total, 0)
  );

  return {
    customer_id: customer.id,
    billing_period_id: period.id,
    period_start: period.period_start,
    period_end: period.period_end,
    total_units,
    total_amount,
    currency: customer.currency || 'USD',
    line_items,
    generated_at: new Date().toISOString(),
  };
}

async function saveInvoice(pool, invoice, s3_key) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // One invoice per period makes replaying a billing trigger safe.
    const inserted = await client.query(
      `INSERT INTO invoices
         (customer_id, billing_period_id, total_units, total_amount, currency, status, s3_key)
       VALUES ($1,$2,$3,$4,$5,'finalized',$6)
       ON CONFLICT (billing_period_id) DO UPDATE
         SET total_units = EXCLUDED.total_units,
             total_amount = EXCLUDED.total_amount,
             currency = EXCLUDED.currency,
             status = EXCLUDED.status,
             s3_key = EXCLUDED.s3_key
       RETURNING id`,
      [
        invoice.customer_id,
        invoice.billing_period_id,
        invoice.total_units,
        invoice.total_amount,
        invoice.currency,
        s3_key,
      ]
    );

    const invoice_id = inserted.rows[0].id;

    // Replacing lines keeps an upserted invoice internally consistent.
    await client.query('DELETE FROM invoice_line_items WHERE invoice_id = $1', [invoice_id]);

    for (const item of invoice.line_items) {
      await client.query(
        `INSERT INTO invoice_line_items (invoice_id, rate_key, units, unit_rate, line_total)
         VALUES ($1,$2,$3,$4,$5)`,
        [invoice_id, item.rate_key, item.units, item.unit_rate, item.line_total]
      );
    }

    await client.query(
      "UPDATE billing_periods SET status = 'invoiced' WHERE id = $1",
      [invoice.billing_period_id]
    );

    await client.query('COMMIT');
    return invoice_id;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { buildInvoice, roundMoney, saveInvoice };
