#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
TAG="${IMAGE_TAG:-$(date +%Y%m%d%H%M%S)}"
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
REGISTRY="${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"

services=(
  "ingestion:services/ingestion/Dockerfile:metering-ingestion"
  "metering-worker:services/metering-worker/Dockerfile:metering-metering-worker"
  "audit-worker:services/audit-worker/Dockerfile:metering-audit-worker"
  "billing:services/billing/Dockerfile:metering-billing"
  "admin-api:services/admin-api/Dockerfile:metering-admin-api"
)

echo "Using AWS profile: ${AWS_PROFILE:-default}"
echo "Using AWS region: $REGION"
echo "Using image tag: $TAG"

aws ecr get-login-password --region "$REGION" \
  | docker login --username AWS --password-stdin "$REGISTRY"

for item in "${services[@]}"; do
  IFS=':' read -r name dockerfile repo <<< "$item"
  image="${REGISTRY}/${repo}:${TAG}"

  echo "Building $name -> $image"
  docker build -f "$dockerfile" -t "$image" .

  echo "Pushing $image"
  docker push "$image"
done

echo "Pushed all images with tag: $TAG"
