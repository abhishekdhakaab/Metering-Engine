CREATE TABLE api_keys (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   UUID        NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  key_hash      CHAR(64)    UNIQUE NOT NULL,
  key_prefix    VARCHAR(10) NOT NULL,
  name          VARCHAR(100),
  is_active     BOOLEAN     NOT NULL DEFAULT true,
  last_used_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_api_keys_hash ON api_keys(key_hash);


GRANT SELECT, INSERT, UPDATE ON api_keys TO metering_app;
