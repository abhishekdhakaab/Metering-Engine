const { v4: uuidv4 } = require('uuid');
const router = require('express').Router();

const auth        = require('../middleware/auth');
const quotaGate   = require('../middleware/quotaGate');
const idempotency = require('../middleware/idempotency');
const producer    = require('../kafka/producer');
const pool        = require('../db/postgres');

const adapter = require('../../../../adapters');

router.post('/', auth, quotaGate, idempotency, async (req, res) => {
  try {
    let event;
    try {
      event = adapter.parseEvent(req.body);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const event_id    = uuidv4();
    const received_at = new Date().toISOString();

    const full = {
      event_id,
      customer_id:    req.customer_id,
      api_key_id:     req.api_key_id,
      api_key_prefix: req.api_key_prefix,
      ...adapter.enrichMetadata(event),
      idempotency_key: req.idempotency_key || null,
      received_at,
      adapter: process.env.DOMAIN_ADAPTER || 'generic',
    };

    await producer.publish(full);

    // Kafka acceptance is the durability boundary; this lookup row is best-effort metadata.
    if (req.idempotency_key) {
      pool.query(
        `INSERT INTO idempotency_keys (key, customer_id, event_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (customer_id, key) DO NOTHING`,
        [req.idempotency_key, req.customer_id, event_id]
      ).catch((err) => {
        console.error('idempotency persist failed:', err.message);
      });
    }

    return res.status(202).json({
      event_id,
      status:    'queued',
      queued_at: received_at,
    });

  } catch (err) {
    console.error('ingestion error:', err.message);
    return res.status(500).json({ error: 'internal error' });
  }
});

module.exports = router;
