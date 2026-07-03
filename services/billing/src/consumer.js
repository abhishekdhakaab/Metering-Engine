const { Kafka } = require('kafkajs');
const { processBillingTrigger } = require('./processor');

const kafka = new Kafka({
  clientId: 'billing-service',
  brokers: process.env.KAFKA_BROKERS.split(','),
});

const consumer = kafka.consumer({ groupId: 'billing-service' });

async function start() {
  await consumer.connect();
  await consumer.subscribe({ topic: 'billing-triggers', fromBeginning: true });

  await consumer.run({
    autoCommit: false,
    eachBatch: async ({ batch, resolveOffset, heartbeat, commitOffsetsIfNecessary }) => {
      for (const message of batch.messages) {
        const trigger = JSON.parse(message.value.toString());
        const result = await processBillingTrigger(trigger);
        console.log('billing trigger processed:', JSON.stringify(result));

        resolveOffset(message.offset);
        await heartbeat();
      }

      await commitOffsetsIfNecessary();
    },
  });
}

async function stop() {
  await consumer.disconnect();
}

module.exports = { start, stop };
