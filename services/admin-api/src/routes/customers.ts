import crypto from 'crypto';
import { Router } from 'express';
import pool from '../db/postgres';
import redis from '../redis';
import { CreateCustomerBody, QuotaPatchBody } from '../types';

const router = Router();

function hashKey(raw: string) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

router.get('/', async (_req, res) => {
  const result = await pool.query(
    `SELECT id, name, email, plan, quota_limit, quota_soft_pct, is_active, created_at
       FROM customers
      WHERE is_active = true
      ORDER BY created_at DESC
      LIMIT 100`
  );
  return res.json({ customers: result.rows });
});

router.post('/', async (req, res) => {
  const body = req.body as CreateCustomerBody;

  if (!body.name || !body.email) {
    return res.status(400).json({ error: 'name and email are required' });
  }

  // The raw key is returned once; only its digest and display prefix are stored.
  const raw = `mk_live_${crypto.randomBytes(16).toString('hex')}`;
  const keyHash = hashKey(raw);
  const keyPrefix = raw.slice(0, 10);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const customer = await client.query(
      `INSERT INTO customers
         (name, email, plan, quota_limit, quota_soft_pct, billing_rate)
       VALUES ($1,$2,COALESCE($3,'starter'),COALESCE($4,100000),COALESCE($5,80),COALESCE($6,0.00001000))
       RETURNING *`,
      [
        body.name,
        body.email,
        body.plan || null,
        body.quota_limit || null,
        body.quota_soft_pct || null,
        body.billing_rate || null,
      ]
    );

    await client.query(
      `INSERT INTO api_keys (customer_id, key_hash, key_prefix, name)
       VALUES ($1,$2,$3,$4)`,
      [customer.rows[0].id, keyHash, keyPrefix, 'Default key']
    );

    await client.query('COMMIT');

    return res.status(201).json({
      id: customer.rows[0].id,
      api_key: raw,
      api_key_prefix: keyPrefix,
    });
  } catch (err: any) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      return res.status(409).json({ error: 'customer already exists' });
    }
    console.error('create customer failed:', err.message);
    return res.status(500).json({ error: 'internal error' });
  } finally {
    client.release();
  }
});

router.patch('/:id/quota', async (req, res) => {
  const body = req.body as QuotaPatchBody;

  if (!Number.isInteger(body.quota_limit) || body.quota_limit < 1) {
    return res.status(400).json({ error: 'quota_limit must be a positive integer' });
  }
  if (body.quota_soft_pct !== undefined && (!Number.isInteger(body.quota_soft_pct) || body.quota_soft_pct < 1 || body.quota_soft_pct > 100)) {
    return res.status(400).json({ error: 'quota_soft_pct must be 1-100' });
  }

  const result = await pool.query(
    `UPDATE customers
        SET quota_limit = $2,
            quota_soft_pct = COALESCE($3, quota_soft_pct),
            updated_at = now()
      WHERE id = $1
      RETURNING id, name, email, plan, quota_limit, quota_soft_pct, quota_period`,
    [req.params.id, body.quota_limit, body.quota_soft_pct || null]
  );

  if (result.rows.length === 0) {
    return res.status(404).json({ error: 'customer not found' });
  }

  // Invalidate immediately so ingestion does not enforce stale policy for five minutes.
  await redis.del(`quota_cfg:${req.params.id}`);
  return res.json(result.rows[0]);
});

export default router;
