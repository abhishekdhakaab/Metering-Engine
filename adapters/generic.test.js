const assert = require('node:assert/strict');
const test = require('node:test');

const adapter = require('./generic');

test('parses generic usage event', () => {
  const event = adapter.parseEvent({
    event_type: 'api_call',
    units: 3,
    occurred_at: '2026-05-15T10:00:00Z',
  });

  assert.equal(event.event_type, 'api_call');
  assert.equal(event.units, 3);
  assert.equal(adapter.getUnit(event), 3);
  assert.equal(adapter.getRateKey(event), 'api_call');
});

test('defaults generic units to one', () => {
  const event = adapter.parseEvent({
    event_type: 'api_call',
    occurred_at: '2026-05-15T10:00:00Z',
  });

  assert.equal(event.units, 1);
});
