CREATE TABLE usage_events (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     UUID        NOT NULL REFERENCES customers(id),
  api_key_id      UUID        NOT NULL REFERENCES api_keys(id),
  event_type      VARCHAR(50) NOT NULL,
  units           INTEGER     NOT NULL DEFAULT 1,
  metadata        JSONB,
  idempotency_key VARCHAR(255),
  occurred_at     TIMESTAMPTZ NOT NULL,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_ue_customer_time ON usage_events(customer_id, occurred_at DESC);

CREATE INDEX idx_ue_occurred ON usage_events(occurred_at DESC);

GRANT SELECT, INSERT ON usage_events TO metering_app;
