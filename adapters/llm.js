const MODEL_RATES = new Set([
  'gpt-4o',
  'gpt-4o-mini',
  'claude-3-5-sonnet',
  'llama-3-70b',
]);

function parseEvent(body) {
  const { model_id, prompt_tokens, completion_tokens, latency_ms, occurred_at, metadata } = body;

  if (!model_id || typeof model_id !== 'string') {
    throw new Error('model_id is required and must be a string');
  }

  if (!Number.isInteger(prompt_tokens) || prompt_tokens < 0) {
    throw new Error('prompt_tokens must be a non-negative integer');
  }

  if (!Number.isInteger(completion_tokens) || completion_tokens < 0) {
    throw new Error('completion_tokens must be a non-negative integer');
  }

  const total = prompt_tokens + completion_tokens;
  if (total < 1) {
    throw new Error('total token count must be positive');
  }

  if (latency_ms !== undefined && (!Number.isInteger(latency_ms) || latency_ms < 0)) {
    throw new Error('latency_ms must be a non-negative integer');
  }

  if (!occurred_at) {
    throw new Error('occurred_at is required');
  }

  const ts = new Date(occurred_at);
  if (isNaN(ts.getTime())) {
    throw new Error('occurred_at must be a valid ISO 8601 timestamp');
  }

  return {
    event_type: 'llm_inference',
    units: total,
    model_id,
    prompt_tokens,
    completion_tokens,
    latency_ms: latency_ms || null,
    metadata: metadata || {},
    occurred_at: ts.toISOString(),
  };
}

function getUnit(event) {
  return event.units;
}

function getRateKey(event) {
  return event.metadata && event.metadata.model_id
    ? event.metadata.model_id
    : event.model_id;
}

function enrichMetadata(event) {
  const metadata = {
    ...event.metadata,
    model_id: event.model_id,
    prompt_tokens: event.prompt_tokens,
    completion_tokens: event.completion_tokens,
    total_tokens: event.units,
  };

  if (event.latency_ms !== null) {
    metadata.latency_ms = event.latency_ms;
  }

  return {
    event_type: event.event_type,
    units: event.units,
    metadata,
    occurred_at: event.occurred_at,
  };
}

module.exports = { MODEL_RATES, parseEvent, getUnit, getRateKey, enrichMetadata };
