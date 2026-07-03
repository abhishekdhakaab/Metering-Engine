const redis = require('./redis');
const metrics = require('../../common/metrics');

const LOCK_TTL = 5;
const RETRY_DELAY = 5;

function lockKey(shard) {
  return `audit_lock:${shard}`;
}

async function acquireLock(shard) {
  const done = metrics.timeMs();
  while (true) {
    // NX arbitrates ownership; the TTL prevents a crashed holder from wedging a shard.
    const result = await redis.set(lockKey(shard), '1', 'NX', 'EX', LOCK_TTL);
    if (result === 'OK') {
      metrics.histogram('audit_lock_wait_ms', done(), [10, 25, 50, 100, 200, 500], { shard });
      return;
    }

    // Critical sections are short, so a small fixed delay keeps recovery simple.
    metrics.add('audit_lock_acquire_failures_total', 1, { shard });
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY));
  }
}
async function releaseLock(shard) {
  await redis.del(lockKey(shard));
}

module.exports = { acquireLock, releaseLock, lockKey };
