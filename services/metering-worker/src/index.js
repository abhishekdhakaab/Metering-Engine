const consumer = require('./consumer');
const { connectAlertProducer, disconnectAlertProducer } = require('./quotaChecker');
const redis = require('./redis');
const pool  = require('./db/postgres');
const { startMetricsServer } = require('../../common/metricsServer');

const metricsServer = startMetricsServer(process.env.METRICS_PORT || 9101, 'metering-worker');

async function start() {
  try {
    await connectAlertProducer();
    console.log('alert producer connected');

    await consumer.start();
    console.log('metering worker consuming from raw-events');

  } catch (err) {
    console.error('startup failed:', err.message);
    process.exit(1);
  }
}

async function shutdown() {
  console.log('shutting down metering worker...');
  try {
    await consumer.stop();
    await disconnectAlertProducer();
    await redis.quit();
    await pool.end();
    metricsServer.close();
  } catch (err) {
    console.error('shutdown error:', err.message);
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT',  shutdown);

start();
