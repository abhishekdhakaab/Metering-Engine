const redis = require('./redis');
const metrics = require('../../common/metrics');

const PROCESSED_TTL_SECONDS = 7 * 24 * 60 * 60;

// One Lua call makes the dedupe marker and every counter update atomic.
const INCREMENT_SCRIPT = `
  if redis.call("SET", KEYS[1], "1", "NX", "EX", ARGV[1]) then
    redis.call("ZADD", KEYS[2], ARGV[3], ARGV[3])
    redis.call("HINCRBY", KEYS[3], ARGV[3], ARGV[2])
    redis.call("PFADD", KEYS[4], ARGV[4])
    return 1
  end
  return 0
`;

function getBucket(occurred_at) {
  // Minute buckets allow period range scans without a reset-at-midnight race.
  const epoch = Math.floor(new Date(occurred_at).getTime() / 1000);
  return Math.floor(epoch / 60) * 60;
}

function getMonthKey(occurred_at) {
  const d = new Date(occurred_at);
  const year  = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

async function increment(event) {
  const { customer_id, event_id, units, occurred_at } = event;

  const bucket = getBucket(occurred_at);
  const month  = getMonthKey(occurred_at);

  const done = metrics.timeMs();
  const processed = await redis.eval(
    INCREMENT_SCRIPT,
    4,
    `meter_seen:${event_id}`,
    `quota:${customer_id}`,
    `quota_units:${customer_id}`,
    `hll:${customer_id}:${month}`,
    PROCESSED_TTL_SECONDS,
    units,
    bucket,
    event_id
  );
  const ms = done();
  metrics.histogram('metering_redis_bucket_update_duration_ms', ms, [1, 2, 5, 10, 25, 50]);
  metrics.histogram('metering_redis_pfadd_duration_ms', ms, [1, 2, 5, 10, 25, 50]);

  // Redis returns zero when this event ID has already been applied.
  return processed === 1;
}

module.exports = { increment };
