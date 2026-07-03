CREATE TABLE audit_log (
  seq            BIGSERIAL   PRIMARY KEY,
  event_id       UUID        NOT NULL,
  customer_id    UUID        NOT NULL,
  api_key_prefix VARCHAR(10) NOT NULL,
  event_type     VARCHAR(50) NOT NULL,
  units          INTEGER     NOT NULL,
  metadata       JSONB,
  occurred_at    TIMESTAMPTZ NOT NULL,
  prev_hash      CHAR(64)    NOT NULL,
  this_hash      CHAR(64)    NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_al_customer_seq ON audit_log(customer_id, seq);

GRANT SELECT, INSERT ON audit_log TO metering_app;
GRANT USAGE, SELECT ON SEQUENCE audit_log_seq_seq TO metering_app;
