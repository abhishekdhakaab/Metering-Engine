ALTER TABLE audit_log
  ADD COLUMN IF NOT EXISTS chain_shard INTEGER;

CREATE INDEX IF NOT EXISTS idx_al_chain_shard_seq
  ON audit_log(chain_shard, seq);
