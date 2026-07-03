const { Kafka } = require('kafkajs');
const { acquireLock, releaseLock } = require('./lock');
const { getChainShard, writeAuditRecord } = require('./chain');
const metrics = require('../../common/metrics');

const kafka = new Kafka({
  clientId: 'audit-worker',
  brokers:  process.env.KAFKA_BROKERS.split(','),
});

const TOPIC = 'raw-events';
const GROUP_ID = 'audit-workers';

const consumer = kafka.consumer({ groupId: GROUP_ID });
const admin = kafka.admin();
let lagTimer = null;
async function pollLag() {
  try {
    const [topicOffsets, groupOffsets] = await Promise.all([
      admin.fetchTopicOffsets(TOPIC),
      admin.fetchOffsets({ groupId: GROUP_ID, topic: TOPIC }),
    ]);

    // Only the summed group lag is meaningful while partitions run concurrently.
    const committed = new Map(groupOffsets.map((row) => [String(row.partition), Number(row.offset)]));
    const hasCommittedOffset = [...committed.values()].some((offset) => Number.isFinite(offset) && offset >= 0);
    if (!hasCommittedOffset) {
      metrics.set('audit_kafka_consumer_lag', 0);
      return;
    }

    const lag = topicOffsets.reduce((sum, row) => {
      const end = Number(row.offset);
      const offset = committed.get(String(row.partition));
      if (!Number.isFinite(offset) || offset < 0) return sum + end;
      return sum + Math.max(0, end - offset);
    }, 0);

    metrics.set('audit_kafka_consumer_lag', lag);
  } catch (err) {
    metrics.add('audit_kafka_lag_poll_failures_total');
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

  // Database idempotency makes full-topic replay safe after state loss.
  await consumer.subscribe({ topic: TOPIC, fromBeginning: true });

  await consumer.run({
    autoCommit: false,
    partitionsConsumedConcurrently: Number(process.env.AUDIT_PARTITION_CONCURRENCY || 4),

    eachBatch: async ({ batch, resolveOffset, heartbeat, commitOffsetsIfNecessary }) => {
      let lastOffset = null;

      for (const message of batch.messages) {
        const event = JSON.parse(message.value.toString());
        const shard = getChainShard(event.customer_id);

        // Kafka partition order is not enough: several partitions can share one chain shard.
        await acquireLock(shard);
        try {
          await writeAuditRecord(event, shard);
        } finally {
          await releaseLock(shard);
        }

        resolveOffset(message.offset);
        lastOffset = message.offset;
        await heartbeat();
      }

      // A failed transaction leaves offsets uncommitted for redelivery.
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
