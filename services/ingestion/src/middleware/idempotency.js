const redis = require('../redis');
const pool  = require('../db/postgres');
const metrics = require('../../../common/metrics');

async function idempotency(req, res, next) {
  try {
    const key = req.headers['idempotency-key'];

    if (!key) {
      return next();
    }

    const redisKey = `idem:${req.customer_id}:${key}`;

    // SET NX makes concurrent retries race on one atomic claim.
    const claimed = await redis.set(redisKey, '1', 'NX', 'EX', 86400);

    if (claimed) {
      req.idempotency_key = key;
      return next();
    }

    // Postgres keeps the original event ID after the Redis claim expires.
    const result = await pool.query(
      'SELECT event_id FROM idempotency_keys WHERE customer_id = $1 AND key = $2',
      [req.customer_id, key]
    );

    if (result.rows.length > 0) {
      metrics.add('ingestion_idempotency_hits_total', 1, { path: 'postgres' });
      return res.status(409).json({
        error:    'duplicate',
        event_id: result.rows[0].event_id,
      });
    }

    // The durable insert may still be in flight; rejecting is safer than double billing.
    metrics.add('ingestion_idempotency_hits_total', 1, { path: 'redis' });
    return res.status(409).json({ error: 'duplicate' });
  } catch (err) {
    console.error('idempotency middleware error:', err.message);
    return res.status(503).json({ error: 'service unavailable' });
  }
}

module.exports = idempotency;
