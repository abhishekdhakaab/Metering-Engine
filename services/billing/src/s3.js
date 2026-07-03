const { PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');

const client = new S3Client({
  region: process.env.AWS_REGION || 'us-east-1',
  endpoint: process.env.AWS_S3_ENDPOINT || undefined,
  forcePathStyle: Boolean(process.env.AWS_S3_ENDPOINT),
  credentials: process.env.AWS_ACCESS_KEY_ID
    ? {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      }
    : undefined,
});

function invoiceKey(invoice) {
  const start = new Date(invoice.period_start);
  const year = start.getUTCFullYear();
  const month = String(start.getUTCMonth() + 1).padStart(2, '0');
  return `invoices/${invoice.customer_id}/${year}/${month}/invoice.json`;
}

async function uploadInvoice(invoice) {
  const Bucket = process.env.S3_BUCKET;
  if (!Bucket) throw new Error('S3_BUCKET is required');

  const Key = invoiceKey(invoice);

  await client.send(new PutObjectCommand({
    Bucket,
    Key,
    Body: JSON.stringify(invoice, null, 2),
    ContentType: 'application/json',
  }));

  return Key;
}

module.exports = { invoiceKey, uploadInvoice };
