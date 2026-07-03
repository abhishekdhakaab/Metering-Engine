const consumer = require('./consumer');
const pool = require('./db/postgres');
const { startMetricsServer } = require('../../common/metricsServer');

const metricsServer = startMetricsServer(process.env.METRICS_PORT || 9103, 'billing');

async function start() {
  try {
    await consumer.start();
    console.log('billing service consuming from billing-triggers');
  } catch (err) {
    console.error('startup failed:', err.message);
    process.exit(1);
  }
}

async function shutdown() {
  console.log('shutting down billing service...');
  try {
    await consumer.stop();
    await pool.end();
    metricsServer.close();
  } catch (err) {
    console.error('shutdown error:', err.message);
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

start();
