const assert = require('node:assert/strict');
const test = require('node:test');

const { buildInvoice, roundMoney } = require('./invoice');

test('roundMoney keeps invoice amounts at four decimal places', () => {
  assert.equal(roundMoney(1.23456), 1.2346);
  assert.equal(roundMoney(1.23454), 1.2345);
});

test('buildInvoice creates line items and totals', () => {
  const invoice = buildInvoice({
    customer: {
      id: 'customer-1',
      currency: 'USD',
    },
    period: {
      id: 'period-1',
      period_start: '2026-05-01T00:00:00.000Z',
      period_end: '2026-06-01T00:00:00.000Z',
    },
    usage: [
      { rate_key: 'api_call', total_units: 1500 },
      { rate_key: 'compute_unit', total_units: 250 },
    ],
    rates: {
      api_call: 0.00001,
      compute_unit: 0.00005,
    },
  });

  assert.equal(invoice.total_units, 1750);
  assert.equal(invoice.total_amount, 0.0275);
  assert.deepEqual(invoice.line_items.map((item) => item.line_total), [0.015, 0.0125]);
});

test('buildInvoice fails when a rate is missing', () => {
  assert.throws(() => buildInvoice({
    customer: { id: 'customer-1', currency: 'USD' },
    period: { id: 'period-1' },
    usage: [{ rate_key: 'api_call', total_units: 1 }],
    rates: {},
  }), /missing rate/);
});
