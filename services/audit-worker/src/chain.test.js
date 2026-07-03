const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const { buildContent, computeHmac } = require('./chain');

test('builds deterministic audit-chain content', () => {
  const event = {
    event_id: 'bf4e49c9-fd42-45bc-933b-d268c0eb80a3',
    customer_id: 'cef4661d-a13f-4e09-8193-605cfdb8e7b5',
    event_type: 'api_call',
    units: 5,
    occurred_at: '2026-05-15T20:54:00.000Z',
  };

  const prev = '0'.repeat(64);

  assert.equal(
    buildContent(event, prev),
    'bf4e49c9-fd42-45bc-933b-d268c0eb80a3|cef4661d-a13f-4e09-8193-605cfdb8e7b5|api_call|5|2026-05-15T20:54:00.000Z|0000000000000000000000000000000000000000000000000000000000000000'
  );
});

test('computes HMAC-SHA256 using AUDIT_HMAC_SECRET', () => {
  process.env.AUDIT_HMAC_SECRET = 'test-secret';

  const content = 'event|customer|api_call|1|2026-05-15T20:54:00.000Z|' + '0'.repeat(64);
  const expected = crypto
    .createHmac('sha256', 'test-secret')
    .update(content)
    .digest('hex');

  assert.equal(computeHmac(content), expected);
});
