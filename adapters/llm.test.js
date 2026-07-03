const assert = require('node:assert/strict');
const test = require('node:test');

const adapter = require('./llm');

test('parses llm inference event into token units', () => {
  const event = adapter.parseEvent({
    model_id: 'gpt-4o',
    prompt_tokens: 512,
    completion_tokens: 128,
    latency_ms: 340,
    occurred_at: '2026-05-15T10:00:00Z',
  });

  assert.equal(event.event_type, 'llm_inference');
  assert.equal(event.units, 640);
  assert.equal(event.occurred_at, '2026-05-15T10:00:00.000Z');
});

test('enriches model and token metadata', () => {
  const event = adapter.parseEvent({
    model_id: 'gpt-4o-mini',
    prompt_tokens: 10,
    completion_tokens: 5,
    occurred_at: '2026-05-15T10:00:00Z',
  });

  const enriched = adapter.enrichMetadata(event);

  assert.equal(enriched.units, 15);
  assert.equal(enriched.metadata.model_id, 'gpt-4o-mini');
  assert.equal(enriched.metadata.total_tokens, 15);
});

test('rejects zero-token requests', () => {
  assert.throws(() => adapter.parseEvent({
    model_id: 'gpt-4o',
    prompt_tokens: 0,
    completion_tokens: 0,
    occurred_at: '2026-05-15T10:00:00Z',
  }), /positive/);
});
