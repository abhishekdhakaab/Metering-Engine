CREATE TABLE billing_periods (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  UUID        NOT NULL REFERENCES customers(id),
  period_start TIMESTAMPTZ NOT NULL,
  period_end   TIMESTAMPTZ NOT NULL,
  status       VARCHAR(20) NOT NULL DEFAULT 'open',
  closed_at    TIMESTAMPTZ,
  UNIQUE (customer_id, period_start)
);

GRANT SELECT, INSERT, UPDATE ON billing_periods TO metering_app;
