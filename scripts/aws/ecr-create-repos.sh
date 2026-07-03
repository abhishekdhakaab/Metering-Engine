#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"

repos=(
  metering-ingestion
  metering-metering-worker
  metering-audit-worker
  metering-billing
  metering-admin-api
)

echo "Using AWS profile: ${AWS_PROFILE:-default}"
echo "Using AWS region: $REGION"
aws sts get-caller-identity

for repo in "${repos[@]}"; do
  if aws ecr describe-repositories --region "$REGION" --repository-names "$repo" >/dev/null 2>&1; then
    echo "ECR repository already exists: $repo"
  else
    aws ecr create-repository \
      --region "$REGION" \
      --repository-name "$repo" \
      --image-scanning-configuration scanOnPush=true \
      --encryption-configuration encryptionType=AES256 >/dev/null
    echo "Created ECR repository: $repo"
  fi
done
