const { Kafka }   = require('kafkajs');
const redis       = require('./redis');
const pool        = require('./db/postgres');
const { increment }     = require('./counter');
const { checkAndAlert } = require('./quotaChecker');
const metrics = require('../../common/metrics');

const adapter = require('../../../adapters');

const kafka = new Kafka({
  clientId: 'metering-worker',
  brokers:  process.env.KAFKA_BROKERS.split(','),
});

const TOPIC = 'raw-events';
const GROUP_ID = 'metering-workers';

const consumer = kafka.consumer({ groupId: GROUP_ID });
const admin = kafka.admin();
let lagTimer = null;

async function pollLag() {
  try {
    const [topicOffsets, groupOffsets] = await Promise.all([
      admin.fetchTopicOffsets(TOPIC),
      admin.fetchOffsets({ groupId: GROUP_ID, topic: TOPIC }),
    ]);
    // Lag must be summed across partitions; a single partition can look caught up by itself.
    const committed = new Map(groupOffsets.map((row) => [String(row.partition), Number(row.offset)]));
    const hasCommittedOffset = [...committed.values()].some((offset) => Number.isFinite(offset) && offset >= 0);
    if (!hasCommittedOffset) {
      metrics.set('metering_kafka_consumer_lag', 0);
      return;
    }
    const lag = topicOffsets.reduce((sum, row) => {
      const end = Number(row.offset);
      const offset = committed.get(String(row.partition));
      if (!Number.isFinite(offset) || offset < 0) return sum + end;
      return sum + Math.max(0, end - offset);
    }, 0);

    metrics.set('metering_kafka_consumer_lag', lag);
  } catch (err) {
    metrics.add('metering_kafka_lag_poll_failures_total');
  }
}

async function startLagMonitor() {
  await admin.connect();
  await pollLag();
  lagTimer = setInterval(pollLag, Number(process.env.KAFKA_LAG_POLL_MS || 5000));
  lagTimer.unref();
}
async function start() {
  await consumer.connect();
  await startLagMonitor();

  // Replaying from the beginning can rebuild Redis; the increment script rejects repeats.
  await consumer.subscribe({ topic: TOPIC, fromBeginning: true });

  await consumer.run({
    autoCommit: false,
    eachBatch: async ({ batch, resolveOffset, heartbeat, commitOffsetsIfNecessary }) => {
      let lastOffset = null;

      for (const message of batch.messages) {
        const done = metrics.timeMs();
        const event = JSON.parse(message.value.toString());

        const units = adapter.getUnit(event);

        const processed = await increment({ ...event, units });
        // Duplicate delivery is expected after a crash and needs no second quota check.
        if (!processed) {
          resolveOffset(message.offset);
          lastOffset = message.offset;
          metrics.set('metering_kafka_consumer_lag', Math.max(0, Number(batch.highWatermark) - Number(message.offset) - 1));
          await heartbeat();
          continue;
        }
        const cfgKey = `quota_cfg:${event.customer_id}`;
        let cfg = await redis.hgetall(cfgKey);

        if (!cfg || !cfg.quota_limit) {
          const result = await pool.query(
            'SELECT quota_limit, quota_soft_pct FROM customers WHERE id = $1',
            [event.customer_id]
          );
          if (result.rows.length > 0) {
            cfg = result.rows[0];
            await redis.hmset(cfgKey, {
              quota_limit:    String(cfg.quota_limit),
              quota_soft_pct: String(cfg.quota_soft_pct),
            });
            await redis.expire(cfgKey, 300);
          }
        }

        if (cfg && cfg.quota_limit) {
          await checkAndAlert(event.customer_id, cfg);
        }

        metrics.add('metering_events_processed_total');
        metrics.histogram('metering_processing_duration_ms', done(), [5, 10, 20, 30, 50, 100]);

        resolveOffset(message.offset);
        lastOffset = message.offset;
        metrics.set('metering_kafka_consumer_lag', Math.max(0, Number(batch.highWatermark) - Number(message.offset) - 1));
        await heartbeat();
      }

      // Offsets move only after Redis and alert work succeeds for the whole batch.
      await commitOffsetsIfNecessary();
      if (lastOffset !== null) {
        await consumer.commitOffsets([{
          topic: batch.topic,
          partition: batch.partition,
          offset: String(Number(lastOffset) + 1),
        }]);
      }
    },
  });
}
async function stop() {
  if (lagTimer) clearInterval(lagTimer);
  await admin.disconnect();
  await consumer.disconnect();
}

module.exports = { start, stop };
