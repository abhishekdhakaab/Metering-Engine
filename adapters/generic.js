function parseEvent(body) {
  const { event_type, units, occurred_at, metadata } = body;

  if (!event_type || typeof event_type !== 'string') {
    throw new Error('event_type is required and must be a string');
  }

  if (units !== undefined) {
    if (!Number.isInteger(units) || units < 1) {
      throw new Error('units must be a positive integer');
    }
  }

  if (!occurred_at) {
    throw new Error('occurred_at is required');
  }

  const ts = new Date(occurred_at);
  if (isNaN(ts.getTime())) {
    throw new Error('occurred_at must be a valid ISO 8601 timestamp');
  }
  return {
    event_type,
    units: units || 1,
    metadata: metadata || {},
    occurred_at: ts.toISOString(),
  };
}

function getUnit(event) {
  return event.units || 1;
}

function getRateKey(event) {
  return event.event_type;
}

function enrichMetadata(event) {
  return event;
}

module.exports = { parseEvent, getUnit, getRateKey, enrichMetadata };
