import { Router } from 'express';
import pool from '../db/postgres';
import redis from '../redis';

const router = Router();

function monthBounds(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}

router.get('/:id/usage', async (req, res) => {
  const { start, end } = monthBounds();
  const month = `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, '0')}`;

  const customer = await pool.query(
    'SELECT id, quota_limit FROM customers WHERE id = $1',
    [req.params.id]
  );

  if (customer.rows.length === 0) {
    return res.status(404).json({ error: 'customer not found' });
  }

  const exact = await pool.query(
    `SELECT COALESCE(SUM(units), 0)::bigint AS total
       FROM usage_events
      WHERE customer_id = $1 AND occurred_at >= $2 AND occurred_at < $3`,
    [req.params.id, start.toISOString(), end.toISOString()]
  );

  const approx = await redis.pfcount(`hll:${req.params.id}:${month}`);
  const unitsExact = Number(exact.rows[0].total);
  const quotaLimit = Number(customer.rows[0].quota_limit);
  const pctUsed = quotaLimit === 0 ? 0 : Number(((unitsExact / quotaLimit) * 100).toFixed(2));

  let quotaStatus = 'ok';
  if (pctUsed >= 100) quotaStatus = 'hard_limit';
  else if (pctUsed >= 80) quotaStatus = 'soft_warn';

  return res.json({
    customer_id: req.params.id,
    period: month,
    units_used_approx: approx,
    units_used_exact: unitsExact,
    quota_limit: quotaLimit,
    quota_remaining: Math.max(quotaLimit - unitsExact, 0),
    pct_used: pctUsed,
    quota_status: quotaStatus,
    period_resets_at: end.toISOString(),
  });
});

export default router;
