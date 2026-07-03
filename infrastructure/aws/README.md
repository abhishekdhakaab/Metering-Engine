# AWS Smoke Deployment Guide

This project is intentionally benchmarked locally to avoid surprise cloud spend.
The AWS path below is a small smoke deployment story: ECR image publishing, S3
invoice upload, and optional RDS PostgreSQL migrations. Do not start EKS or MSK
unless you explicitly want to pay for them.

## Cost Guardrails First

1. Pick one region and use it everywhere. The examples use `us-east-1`.
2. Create an AWS Budget in the console before provisioning anything.
   Recommended starter budget: `$5` monthly actual cost alert.
3. Use a named CLI profile instead of default credentials:

   ```bash
   aws configure --profile metering-smoke
   export AWS_PROFILE=metering-smoke
   export AWS_REGION=us-east-1
   ```

4. Check identity before every run:

   ```bash
   aws sts get-caller-identity
   ```

5. Avoid these for the smoke test:
   - EKS cluster: useful for the story, but the control plane has hourly cost.
   - MSK cluster/serverless: managed Kafka is not needed for the small smoke.
   - NAT Gateway: easy to forget, often more expensive than the workload.

## What We Actually Smoke Test

The low-cost AWS smoke target is:

- Amazon ECR: store the five Node.js service images.
- Amazon S3: upload one invoice JSON through the same S3-compatible path used by MinIO.
- Optional Amazon RDS PostgreSQL: run migrations against a tiny/free-tier eligible database.

Kafka and Redis remain local/simulated for the smoke. That is intentional: the
resume claim should say the system is AWS-ready and uses AWS-compatible services,
while all performance numbers are collected locally.

## Step 1: Create ECR Repositories

```bash
export AWS_PROFILE=metering-smoke
export AWS_REGION=us-east-1
bash scripts/aws/ecr-create-repos.sh
```

This creates:

- `metering-ingestion`
- `metering-metering-worker`
- `metering-audit-worker`
- `metering-billing`
- `metering-admin-api`

## Step 2: Build and Push Images

```bash
export AWS_PROFILE=metering-smoke
export AWS_REGION=us-east-1
export IMAGE_TAG=$(git rev-parse --short HEAD 2>/dev/null || date +%Y%m%d%H%M%S)
bash scripts/aws/ecr-build-push.sh
```

Expected result: each image is tagged and pushed to ECR with the same
`IMAGE_TAG`.

## Step 3: Create S3 Bucket

Choose a globally unique bucket name:

```bash
export S3_BUCKET=metering-invoices-$USER-$(date +%Y%m%d)
aws s3api create-bucket --bucket "$S3_BUCKET" --region "$AWS_REGION"
```

For regions other than `us-east-1`, include:

```bash
--create-bucket-configuration LocationConstraint="$AWS_REGION"
```

## Step 4: S3 Invoice Upload Smoke

```bash
export S3_BUCKET=<your-bucket-name>
bash scripts/aws/s3-invoice-smoke.sh
```

The script uploads a small invoice-like JSON file, reads it back, and deletes it.
This proves the invoice archive path works against real S3 without running the
full cloud stack.

## Optional Step 5: RDS PostgreSQL Migration Smoke

Only do this if you are comfortable with RDS costs and have created a tiny
PostgreSQL instance. Use a restricted app role just like local Docker.

```bash
export DATABASE_URL='postgresql://postgres:<password>@<rds-endpoint>:5432/metering'
export POSTGRES_APP_PASSWORD='<restricted-app-role-password>'
bash scripts/aws/rds-run-migrations.sh
```

After the test, stop or delete the database if you do not need it.

## Cleanup

Delete the S3 bucket contents and bucket:

```bash
aws s3 rm "s3://$S3_BUCKET" --recursive
aws s3api delete-bucket --bucket "$S3_BUCKET"
```

Delete ECR repositories if this was a one-time smoke:

```bash
for repo in metering-ingestion metering-metering-worker metering-audit-worker metering-billing metering-admin-api; do
  aws ecr delete-repository --repository-name "$repo" --force
done
```

## Resume Wording

Use precise wording:

> Published containerized microservices to Amazon ECR and validated the invoice
> archival path against Amazon S3; designed AWS-ready deployment architecture for
> EKS/RDS/MSK while collecting performance benchmarks locally to control cost.

Do not claim full EKS/MSK production deployment unless you actually run it.
