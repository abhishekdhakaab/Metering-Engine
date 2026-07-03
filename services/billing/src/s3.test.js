const assert = require('node:assert/strict');
const test = require('node:test');

const { invoiceKey } = require('./s3');

test('invoiceKey uses customer and billing month', () => {
  assert.equal(
    invoiceKey({
      customer_id: 'customer-1',
      period_start: '2026-05-01T00:00:00.000Z',
    }),
    'invoices/customer-1/2026/05/invoice.json'
  );
});
