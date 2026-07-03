const consumer = require('./consumer');
const redis    = require('./redis');
const pool     = require('./db/postgres');
const { startMetricsServer } = require('../../common/metricsServer');

const metricsServer = startMetricsServer(process.env.METRICS_PORT || 9102, 'audit-worker');

async function start() {
  try {
    await consumer.start();
    console.log('audit worker consuming from raw-events');
  } catch (err) {
    console.error('startup failed:', err.message);
    process.exit(1);
  }
}

async function shutdown() {
  console.log('shutting down audit worker...');
  try {
    await consumer.stop();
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
