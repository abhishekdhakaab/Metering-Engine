const redis = require('../redis');
const pool  = require('../db/postgres');
const metrics = require('../../../common/metrics');

function getPeriodStart() {
  const now = new Date();
  return Math.floor(
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).getTime() / 1000
  );
}

function getPeriodEnd() {
  const now = new Date();
  return Math.floor(
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).getTime() / 1000
  );
}

async function quotaGate(req, res, next) {
  try {
    const cid = req.customer_id;
    const cfgKey = `quota_cfg:${cid}`;

    let cfg = await redis.hgetall(cfgKey);

    // Quota policy changes infrequently, so a short cache keeps Postgres off the hot path.
    if (!cfg || !cfg.quota_limit) {
      const result = await pool.query(
        'SELECT quota_limit, quota_soft_pct, quota_period FROM customers WHERE id = $1',
        [cid]
      );

      if (result.rows.length === 0) {
        return res.status(401).json({ error: 'customer not found' });
      }

      cfg = result.rows[0];

      await redis.hmset(cfgKey, {
        quota_limit:   String(cfg.quota_limit),
        quota_soft_pct: String(cfg.quota_soft_pct),
        quota_period:  cfg.quota_period,
      });
      await redis.expire(cfgKey, 300);
    }

    const limit      = Number(cfg.quota_limit);
    const periodStart = getPeriodStart();
    const periodEnd   = getPeriodEnd();

    const quotaKey = `quota:${cid}`;
    const unitsKey = `quota_units:${cid}`;
    const buckets = await redis.zrangebyscore(quotaKey, periodStart, '+inf');
    const values = buckets.length > 0 ? await redis.hmget(unitsKey, ...buckets) : [];
    const total = values.reduce((sum, value) => sum + Number(value || 0), 0);

    // Old buckets are removed lazily to avoid a global reset race at month-end.
    const expired = await redis.zrangebyscore(quotaKey, 0, periodStart - 1);
    if (expired.length > 0) {
      await redis.zrem(quotaKey, ...expired);
      await redis.hdel(unitsKey, ...expired);
    }

    // Metering is asynchronous, so a small in-flight overshoot is possible.
    if (total >= limit) {
      const now = Math.floor(Date.now() / 1000);
      metrics.add('ingestion_quota_rejections_total', 1, { customer_id: cid });
      return res
        .status(429)
        .set('X-RateLimit-Limit',     String(limit))
        .set('X-RateLimit-Remaining', '0')
        .set('X-RateLimit-Reset',     String(periodEnd))
        .set('Retry-After',           String(periodEnd - now))
        .json({ error: 'quota exceeded' });
    }

    req.quota = { limit, period_start: periodStart };
    return next();
  } catch (err) {
    console.error('quota middleware error:', err.message);
    return res.status(503).json({ error: 'service unavailable' });
  }
}

module.exports = quotaGate;
