import { Kafka } from 'kafkajs';

const kafka = new Kafka({
  clientId: 'admin-api',
  brokers: process.env.KAFKA_BROKERS.split(','),
});

const producer = kafka.producer({ allowAutoTopicCreation: false });

let connected = false;

export async function connectKafka() {
  await producer.connect();
  connected = true;
}

export async function disconnectKafka() {
  await producer.disconnect();
  connected = false;
}

export function kafkaConnected() {
  return connected;
}

export async function publishBillingTrigger(trigger: object) {
  const customerId = (trigger as any).customer_id;

  await producer.send({
    topic: 'billing-triggers',
    messages: [{
      key: customerId,
      value: JSON.stringify(trigger),
    }],
    acks: -1,
  });
}
