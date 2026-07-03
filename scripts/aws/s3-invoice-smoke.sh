#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
BUCKET="${S3_BUCKET:?Set S3_BUCKET to the invoice bucket name}"
KEY="smoke/invoice-$(date +%Y%m%d%H%M%S).json"
TMP_FILE="$(mktemp)"

cleanup() {
  rm -f "$TMP_FILE"
}
trap cleanup EXIT

cat > "$TMP_FILE" <<JSON
{
  "customer_id": "aws-smoke-customer",
  "period_start": "2026-05-01T00:00:00.000Z",
  "period_end": "2026-06-01T00:00:00.000Z",
  "total_units": 42,
  "total_amount": 0.42,
  "currency": "USD",
  "generated_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
JSON

echo "Using AWS profile: ${AWS_PROFILE:-default}"
echo "Using AWS region: $REGION"
echo "Uploading s3://$BUCKET/$KEY"
aws s3api put-object \
  --region "$REGION" \
  --bucket "$BUCKET" \
  --key "$KEY" \
  --body "$TMP_FILE" \
  --content-type application/json >/dev/null

echo "Reading object metadata"
aws s3api head-object \
  --region "$REGION" \
  --bucket "$BUCKET" \
  --key "$KEY" \
  --query '{ContentLength:ContentLength,ContentType:ContentType,LastModified:LastModified}'

echo "Deleting smoke object"
aws s3api delete-object \
  --region "$REGION" \
  --bucket "$BUCKET" \
  --key "$KEY" >/dev/null

echo "S3 invoice smoke passed"
