import { Router } from 'express';
import pool from '../db/postgres';

const router = Router();

function s3Url(key: string | null) {
  if (!key) return null;
  const endpoint = process.env.AWS_S3_ENDPOINT;
  const bucket = process.env.S3_BUCKET;
  if (endpoint) return `${endpoint}/${bucket}/${key}`;
  return `s3://${bucket}/${key}`;
}

router.get('/:id/invoices', async (req, res) => {
  const result = await pool.query(
    `SELECT i.id, i.billing_period_id, bp.period_start, bp.period_end,
            i.total_units, i.total_amount, i.currency, i.status, i.s3_key, i.generated_at
       FROM invoices i
       JOIN billing_periods bp ON bp.id = i.billing_period_id
      WHERE i.customer_id = $1
      ORDER BY bp.period_start DESC`,
    [req.params.id]
  );

  return res.json({
    customer_id: req.params.id,
    invoices: result.rows.map((row) => ({
      ...row,
      s3_url: s3Url(row.s3_key),
    })),
  });
});

export default router;
