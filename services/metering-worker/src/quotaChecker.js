const { Kafka } = require('kafkajs');
const redis = require('./redis');
const metrics = require('../../common/metrics');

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

const kafka = new Kafka({
  clientId: 'metering-worker-alerts',
  brokers: process.env.KAFKA_BROKERS.split(','),
});

const alertProducer = kafka.producer({ allowAutoTopicCreation: false });

async function connectAlertProducer() {
  await alertProducer.connect();
}

async function disconnectAlertProducer() {
  await alertProducer.disconnect();
}

async function sendAlert(customer_id, type, total, limit, period_end) {
  await alertProducer.send({
    topic: 'quota-alerts',
    messages: [{
      key: customer_id,
      value: JSON.stringify({
        customer_id,
        alert_type:  type,
        total_units: total,
        quota_limit: limit,
        period_end,
      }),
    }],
  });
}

async function checkAndAlert(customer_id, cfg) {
  const limit    = Number(cfg.quota_limit);
  const soft_pct = Number(cfg.quota_soft_pct);

  const period_start = getPeriodStart();
  const period_end   = getPeriodEnd();
  const now          = Math.floor(Date.now() / 1000);
  const ttl          = period_end - now;

  const quotaKey = `quota:${customer_id}`;
  const unitsKey = `quota_units:${customer_id}`;
  const buckets = await redis.zrangebyscore(quotaKey, period_start, '+inf');
  const values = buckets.length > 0 ? await redis.hmget(unitsKey, ...buckets) : [];
  const total = values.reduce((sum, value) => sum + Number(value || 0), 0);

  // Cleanup is lazy so billing-period rollover never needs a coordinated reset.
  const expired = await redis.zrangebyscore(quotaKey, 0, period_start - 1);
  if (expired.length > 0) {
    await redis.zrem(quotaKey, ...expired);
    await redis.hdel(unitsKey, ...expired);
  }

  if (total >= limit) {
    // Alert markers expire at the next period, allowing the new month to notify again.
    const sent = await redis.get(`alert_sent:${customer_id}:100`);
    if (!sent) {
      await sendAlert(customer_id, 'hard_limit_reached', total, limit, period_end);
      metrics.add('metering_alerts_published_total', 1, { alert_type: 'hard' });
      await redis.set(`alert_sent:${customer_id}:100`, '1', 'EX', ttl);
    }
    metrics.add('metering_quota_checks_total', 1, { result: 'hard_limit' });
    return 'hard_limit';
  }

  if (total >= limit * (soft_pct / 100)) {
    const sent = await redis.get(`alert_sent:${customer_id}:80`);
    if (!sent) {
      await sendAlert(customer_id, 'soft_limit_reached', total, limit, period_end);
      metrics.add('metering_alerts_published_total', 1, { alert_type: 'soft' });
      await redis.set(`alert_sent:${customer_id}:80`, '1', 'EX', ttl);
    }
    metrics.add('metering_quota_checks_total', 1, { result: 'soft_warn' });
    return 'soft_warn';
  }

  metrics.add('metering_quota_checks_total', 1, { result: 'ok' });
  return 'ok';
}

module.exports = { checkAndAlert, connectAlertProducer, disconnectAlertProducer };
