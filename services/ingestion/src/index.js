const app      = require('./server');
const producer = require('./kafka/producer');
const redis    = require('./redis');
const pool     = require('./db/postgres');

const PORT = process.env.PORT || 3000;

async function start() {
  try {
    await producer.connect();
    console.log('kafka producer connected');

    app.listen(PORT, () => {
      console.log(`ingestion service listening on port ${PORT}`);
      console.log(`adapter: ${process.env.DOMAIN_ADAPTER || 'generic'}`);
    });

  } catch (err) {
    console.error('startup failed:', err.message);
    process.exit(1);
  }
}

async function shutdown() {
  console.log('shutting down...');
  try {
    await producer.disconnect();
    await redis.quit();
    await pool.end();
  } catch (err) {
    console.error('shutdown error:', err.message);
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT',  shutdown);

start();
