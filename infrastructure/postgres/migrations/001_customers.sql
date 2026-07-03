\getenv app_password POSTGRES_APP_PASSWORD
SELECT format('CREATE ROLE metering_app WITH LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'metering_app')
\gexec


CREATE TABLE customers (
  id              UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  name            VARCHAR(255) NOT NULL,
  email           VARCHAR(255) UNIQUE NOT NULL,
  plan            VARCHAR(50)  NOT NULL DEFAULT 'starter',
  quota_limit     BIGINT       NOT NULL DEFAULT 100000,
  quota_soft_pct  INTEGER      NOT NULL DEFAULT 80,
  quota_period    VARCHAR(20)  NOT NULL DEFAULT 'monthly',
  billing_rate    NUMERIC(12,8) NOT NULL DEFAULT 0.00001000,
  currency        VARCHAR(3)   NOT NULL DEFAULT 'USD',
  is_active       BOOLEAN      NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON customers TO metering_app;
