const crypto = require('crypto');
const pool   = require('./db/postgres');
const metrics = require('../../common/metrics');

const GENESIS_HASH = '0'.repeat(64);
const AUDIT_CHAIN_SHARDS = Number(process.env.AUDIT_CHAIN_SHARDS || 16);

function getChainShard(customer_id) {
  const digest = crypto.createHash('sha256').update(customer_id).digest();
  return digest.readUInt32BE(0) % AUDIT_CHAIN_SHARDS;
}

function buildContent(event, prev_hash) {
  // This byte layout is a public contract with the independent Go verifier.
  const { event_id, customer_id, event_type, units, occurred_at } = event;
  return [event_id, customer_id, event_type, String(units), occurred_at, prev_hash].join('|');
}

function computeHmac(content) {
  const done = metrics.timeMs();
  const hash = crypto
    .createHmac('sha256', process.env.AUDIT_HMAC_SECRET)
    .update(content)
    .digest('hex');
  metrics.histogram('audit_hmac_compute_duration_ms', done(), [0.5, 1, 2, 5, 10]);
  return hash;
}

function rawHmac(content) {
  return crypto
    .createHmac('sha256', process.env.AUDIT_HMAC_SECRET)
    .update(content)
    .digest('hex');
}

async function writeAuditRecord(event, shard = getChainShard(event.customer_id)) {
  // Kafka may redeliver after a crash; an existing event is already durable.
  const existing = await pool.query(
    'SELECT seq FROM audit_log WHERE event_id = $1 LIMIT 1',
    [event.event_id]
  );
  if (existing.rows.length > 0) return;

  // The caller holds the shard lock, so this tail cannot fork before insertion.
  const prev = await pool.query(
    'SELECT this_hash FROM audit_log WHERE chain_shard = $1 ORDER BY seq DESC LIMIT 1',
    [shard]
  );
  const prev_hash = prev.rows.length > 0 ? prev.rows[0].this_hash : GENESIS_HASH;

  const content   = buildContent(event, prev_hash);
  const this_hash = computeHmac(content);

  const client = await pool.connect();
  const insertDone = metrics.timeMs();
  try {
    await client.query('BEGIN');

    // Audit and billable usage commit together or not at all.
    const insertedAudit = await client.query(
      `INSERT INTO audit_log
         (event_id, customer_id, api_key_prefix, event_type, units, metadata,
          occurred_at, prev_hash, this_hash, chain_shard)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING seq`,
      [
        event.event_id,
        event.customer_id,
        event.api_key_prefix,
        event.event_type,
        event.units,
        event.metadata || {},
        event.occurred_at,
        prev_hash,
        this_hash,
        shard,
      ]
    );

    await client.query(
      `INSERT INTO usage_events
         (id, customer_id, api_key_id, event_type, units, metadata,
          idempotency_key, occurred_at, received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        event.event_id,
        event.customer_id,
        event.api_key_id,
        event.event_type,
        event.units,
        event.metadata || {},
        event.idempotency_key || null,
        event.occurred_at,
        event.received_at,
      ]
    );

    await client.query('COMMIT');
    metrics.add('audit_records_written_total');
    metrics.set('audit_chain_length_total', Number(insertedAudit.rows[0].seq));
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    metrics.histogram('audit_insert_duration_ms', insertDone(), [10, 20, 50, 100, 250]);
    client.release();
  }
}

module.exports = { buildContent, computeHmac, getChainShard, rawHmac, writeAuditRecord };
