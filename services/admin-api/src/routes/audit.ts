import crypto from 'crypto';
import { Router } from 'express';
import pool from '../db/postgres';
import { AuditVerifyBody } from '../types';

const router = Router();
const GENESIS_HASH = '0'.repeat(64);

function content(row: any, prevHash: string) {
  // Keep this byte-for-byte aligned with the writer and Go verifier.
  return [
    row.event_id,
    row.customer_id,
    row.event_type,
    String(row.units),
    row.occurred_at,
    prevHash,
  ].join('|');
}

function hmac(value: string) {
  return crypto
    .createHmac('sha256', process.env.AUDIT_HMAC_SECRET)
    .update(value)
    .digest('hex');
}

router.get('/customers/:id/audit', async (req, res) => {
  const limit = Math.min(Number(req.query.limit || 100), 500);
  const offset = Number(req.query.offset || 0);
  const params: any[] = [req.params.id, limit, offset];

  let timeFilter = '';
  if (req.query.from) {
    params.push(req.query.from);
    timeFilter += ` AND occurred_at >= $${params.length}`;
  }
  if (req.query.to) {
    params.push(req.query.to);
    timeFilter += ` AND occurred_at < $${params.length}`;
  }

  const result = await pool.query(
    `SELECT seq, event_id, customer_id, api_key_prefix, event_type, units,
            metadata, occurred_at, prev_hash, this_hash, chain_shard, created_at
       FROM audit_log
      WHERE customer_id = $1 ${timeFilter}
      ORDER BY seq ASC
      LIMIT $2 OFFSET $3`,
    params
  );

  return res.json({ customer_id: req.params.id, records: result.rows });
});

router.post('/audit/verify', async (req, res) => {
  const started = Date.now();
  const body = req.body as AuditVerifyBody;
  const filter = body.customer_id || null;
  const batchSize = Math.min(Number(req.query.batch_size || 1000), 5000);
  const client = await pool.connect();

  const prevByChain = new Map<string, string>();
  let verified = 0;
  let matchingVerified = 0;

  try {
    await client.query('BEGIN');
    // A cursor bounds memory even when the audit table grows large.
    await client.query(
      `DECLARE audit_verify_cursor NO SCROLL CURSOR FOR
       SELECT seq, COALESCE(chain_shard, -1) AS chain_shard,
              event_id, customer_id, event_type, units,
              to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at,
              prev_hash, this_hash
         FROM audit_log
        ORDER BY COALESCE(chain_shard, -1), seq ASC`
    );

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const result = await client.query(`FETCH ${batchSize} FROM audit_verify_cursor`);
      if (result.rows.length === 0) break;

      for (const row of result.rows) {
        const chainKey = String(row.chain_shard);
        const prev = prevByChain.get(chainKey) || GENESIS_HASH;

        // Customer filtering affects counts only; integrity still covers every chain.
        if (row.prev_hash !== prev || hmac(content(row, prev)) !== row.this_hash) {
          await client.query('ROLLBACK');
          return res.json({
            status: 'tampered',
            chain_intact: false,
            records_verified: verified,
            matching_records_verified: matchingVerified,
            first_broken_seq: Number(row.seq),
            duration_ms: Date.now() - started,
          });
        }

        prevByChain.set(chainKey, row.this_hash);
        verified += 1;
        if (!filter || row.customer_id === filter) matchingVerified += 1;
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return res.json({
    status: 'ok',
    chain_intact: true,
    records_verified: filter ? matchingVerified : verified,
    global_records_verified: verified,
    ...(filter ? { matching_records_verified: matchingVerified } : {}),
    verification_scope: filter ? 'all_chains_filtered_customer' : 'all_chains',
    chains_verified: prevByChain.size,
    duration_ms: Date.now() - started,
  });
});

export default router;
