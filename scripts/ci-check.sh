#!/usr/bin/env bash
set -euo pipefail

npm test --prefix adapters
npm test --prefix services/ingestion
npm test --prefix services/metering-worker
npm test --prefix services/audit-worker
npm test --prefix services/billing
npm run build --prefix services/admin-api

(
  cd verifier
  GOCACHE="${GOCACHE:-/private/tmp/metering-go-build}" go test ./...
  GOCACHE="${GOCACHE:-/private/tmp/metering-go-build}" go build ./...
)
