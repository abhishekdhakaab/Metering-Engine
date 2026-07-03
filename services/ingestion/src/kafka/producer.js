const { Kafka } = require('kafkajs');
const metrics = require('../../../common/metrics');

const kafka = new Kafka({
  clientId: 'ingestion-service',
  brokers: process.env.KAFKA_BROKERS.split(','),
});

const producer = kafka.producer({
  // Topic shape is provisioned explicitly so partition counts cannot drift.
  allowAutoTopicCreation: false,
});

let connected = false;

async function connect() {
  await producer.connect();
  connected = true;
}

async function disconnect() {
  await producer.disconnect();
  connected = false;
}

function isConnected() {
  return connected;
}

async function publish(event) {
  const done = metrics.timeMs();
  await producer.send({
    topic: 'raw-events',
    messages: [
      {
        // Tenant affinity preserves per-customer ordering across the topic.
        key: event.customer_id,
        value: JSON.stringify(event),
      },
    ],
    acks: -1,
  });
  metrics.histogram('ingestion_kafka_publish_duration_ms', done(), [5, 10, 20, 50, 100, 250]);
}

module.exports = { connect, disconnect, publish, isConnected };
