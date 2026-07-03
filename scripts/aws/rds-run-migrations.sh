#!/usr/bin/env bash
set -euo pipefail

DATABASE_URL="${DATABASE_URL:?Set DATABASE_URL to the target RDS PostgreSQL connection string}"
POSTGRES_APP_PASSWORD="${POSTGRES_APP_PASSWORD:?Set POSTGRES_APP_PASSWORD for the restricted role}"
export POSTGRES_APP_PASSWORD

echo "Running migrations against DATABASE_URL host:"
node -e "const u=new URL(process.env.DATABASE_URL); console.log(u.hostname)"

for file in infrastructure/postgres/migrations/*.sql; do
  echo "Applying $file"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$file"
done

echo "RDS migration smoke passed"
