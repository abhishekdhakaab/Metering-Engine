const cors     = require('cors');
const express = require('express');
const eventsRouter = require('./routes/events');
const producer     = require('./kafka/producer');
const redis        = require('./redis');
const pool         = require('./db/postgres');
const metrics      = require('../../common/metrics');

const app = express();
const eventTimes = [];

app.use(cors({ origin: '*' }));
app.use(express.json());

app.use((req, res, next) => {
  const done = metrics.timeMs();
  res.on('finish', () => {
    const ms = done();
    metrics.add('ingestion_requests_total', 1, { status_code: res.statusCode });
    metrics.histogram('ingestion_request_duration_ms', ms, [5, 10, 20, 50, 100, 250]);

    if (req.path.startsWith('/events') && res.statusCode === 202) {
      const now = Date.now();
      eventTimes.push(now);
      while (eventTimes.length > 0 && eventTimes[0] < now - 10000) eventTimes.shift();
      metrics.set('ingestion_events_per_second', eventTimes.length / 10);
    }
  });
  next();
});

app.use('/events', eventsRouter);

app.get('/health', async (req, res) => {
  try {
    await redis.ping();

    await pool.query('SELECT 1');

    if (!producer.isConnected()) {
      throw new Error('kafka producer not connected');
    }

    res.json({ status: 'ok' });
  } catch (err) {
    res.status(503).json({ status: 'error', detail: err.message });
  }
});

app.get('/metrics', (req, res) => {
  res.type('text/plain').send(metrics.render());
});

module.exports = app;
