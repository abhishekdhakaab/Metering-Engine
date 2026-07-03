CREATE TABLE idempotency_keys (
  customer_id  UUID         NOT NULL,
  key          VARCHAR(255) NOT NULL,
  event_id     UUID         NOT NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ  NOT NULL DEFAULT now() + INTERVAL '24 hours',
  PRIMARY KEY (customer_id, key)
);

CREATE INDEX idx_ik_expires ON idempotency_keys(expires_at);

GRANT SELECT, INSERT, DELETE ON idempotency_keys TO metering_app;
