CREATE TABLE invoices (
  id                UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id       UUID          NOT NULL REFERENCES customers(id),
  billing_period_id UUID          NOT NULL REFERENCES billing_periods(id),
  total_units       BIGINT        NOT NULL,
  total_amount      NUMERIC(14,4) NOT NULL,
  currency          VARCHAR(3)    NOT NULL DEFAULT 'USD',
  status            VARCHAR(20)   NOT NULL DEFAULT 'draft',
  s3_key            TEXT,
  generated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  UNIQUE (billing_period_id)
);

CREATE TABLE invoice_line_items (
  id          UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id  UUID          NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  rate_key    VARCHAR(100)  NOT NULL,
  units       BIGINT        NOT NULL,
  unit_rate   NUMERIC(12,8) NOT NULL,
  line_total  NUMERIC(14,4) NOT NULL
);

GRANT SELECT, INSERT, UPDATE ON invoices TO metering_app;

GRANT SELECT, INSERT, DELETE ON invoice_line_items TO metering_app;

CREATE TABLE rate_table (
  rate_key    VARCHAR(100)  PRIMARY KEY,
  rate        NUMERIC(12,8) NOT NULL,
  description TEXT,
  is_active   BOOLEAN       NOT NULL DEFAULT true,
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON rate_table TO metering_app;
