import app from './server';
import pool from './db/postgres';
import redis from './redis';
import { connectKafka, disconnectKafka } from './kafka/producer';

const PORT = process.env.PORT || 3002;

async function start() {
  try {
    await connectKafka();
    console.log('admin kafka producer connected');

    app.listen(PORT, () => {
      console.log(`admin api listening on port ${PORT}`);
    });
  } catch (err: any) {
    console.error('startup failed:', err.message);
    process.exit(1);
  }
}

async function shutdown() {
  console.log('shutting down admin api...');
  try {
    await disconnectKafka();
    await redis.quit();
    await pool.end();
  } catch (err: any) {
    console.error('shutdown error:', err.message);
  }
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

start();
