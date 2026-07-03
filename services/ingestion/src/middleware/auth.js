const crypto = require('crypto');
const redis = require('../redis');
const pool = require('../db/postgres');
const metrics = require('../../../common/metrics');

function hashKey(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

async function auth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const raw = header.startsWith('Bearer ') ? header.slice(7) : null;

    if (!raw) {
      metrics.add('ingestion_auth_failures_total');
      return res.status(401).json({ error: 'invalid or missing api key' });
    }

    const hash = hashKey(raw);
    const cacheKey = `key_cache:${hash}`;

    const cached = await redis.hgetall(cacheKey);

    // The short cache avoids a database lookup on the request hot path.
    if (cached && cached.customer_id) {
      req.customer_id = cached.customer_id;
      req.api_key_id  = cached.api_key_id;
      req.api_key_prefix = cached.key_prefix;
      return next();
    }

    const result = await pool.query(
      `SELECT id AS api_key_id, customer_id, key_prefix
       FROM api_keys
       WHERE key_hash = $1 AND is_active = true`,
      [hash]
    );

    if (result.rows.length === 0) {
      metrics.add('ingestion_auth_failures_total');
      return res.status(401).json({ error: 'invalid or missing api key' });
    }

    const row = result.rows[0];
    // Five minutes limits how long a revoked key can survive a stale cache entry.
    await redis.hmset(cacheKey, {
      customer_id: row.customer_id,
      api_key_id:  row.api_key_id,
      key_prefix:  row.key_prefix,
    });
    await redis.expire(cacheKey, 300);

    // last_used_at is informational, so it should not delay ingestion.
    pool.query(
      'UPDATE api_keys SET last_used_at = now() WHERE id = $1',
      [row.api_key_id]
    ).catch(() => {});

    req.customer_id    = row.customer_id;
    req.api_key_id     = row.api_key_id;
    req.api_key_prefix = row.key_prefix;
    return next();
  } catch (err) {
    console.error('auth middleware error:', err.message);
    return res.status(503).json({ error: 'service unavailable' });
  }
}

module.exports = auth;
