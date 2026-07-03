const pool = require('./db/postgres');
const {
  aggregateUsage,
  closePeriod,
  getBillingPeriod,
  getCustomer,
  getRates,
} = require('./aggregator');
const { buildInvoice, saveInvoice } = require('./invoice');
const { uploadInvoice } = require('./s3');
const metrics = require('../../common/metrics');

async function processBillingTrigger(trigger) {
  const { customer_id, period_start, period_end } = trigger;

  if (!customer_id || !period_start || !period_end) {
    throw new Error('customer_id, period_start, and period_end are required');
  }

  const customer = await getCustomer(customer_id);
  if (!customer) throw new Error(`customer not found: ${customer_id}`);

  const period = await getBillingPeriod(customer_id, period_start, period_end);
  period.period_start = period_start;
  period.period_end = period_end;

  // Kafka redelivery should return the existing result, not issue a second invoice.
  if (period.status === 'invoiced') {
    metrics.add('billing_periods_skipped_total');
    return { skipped: true, reason: 'already_invoiced', period_id: period.id };
  }

  if (await closePeriod(period.id)) {
    metrics.add('billing_periods_closed_total');
  }

  const adapter = process.env.DOMAIN_ADAPTER || 'generic';
  const aggregateDone = metrics.timeMs();
  const usage = await aggregateUsage(customer_id, period_start, period_end, adapter);
  metrics.histogram('billing_aggregation_duration_ms', aggregateDone(), [100, 500, 1000, 5000, 10000]);
  metrics.add('billing_events_aggregated_total', usage.reduce((sum, item) => sum + item.total_units, 0));
  const rateKeys = usage.map((item) => item.rate_key);
  const rates = await getRates(adapter, customer, rateKeys);

  const invoice = buildInvoice({ customer, period, usage, rates });
  const uploadDone = metrics.timeMs();
  let s3_key;
  // Persist only after archival succeeds so stored invoices always have an object key.
  try {
    s3_key = await uploadInvoice(invoice);
    metrics.histogram('billing_s3_upload_duration_ms', uploadDone(), [100, 500, 1000, 3000, 5000]);
  } catch (err) {
    metrics.add('billing_s3_upload_failures_total');
    throw err;
  }
  metrics.histogram('billing_invoice_total_amount', invoice.total_amount, [0.01, 0.1, 1, 10, 100]);
  const invoice_id = await saveInvoice(pool, invoice, s3_key);

  return {
    skipped: false,
    invoice_id,
    billing_period_id: period.id,
    s3_key,
    total_units: invoice.total_units,
    total_amount: invoice.total_amount,
  };
}

module.exports = { processBillingTrigger };
