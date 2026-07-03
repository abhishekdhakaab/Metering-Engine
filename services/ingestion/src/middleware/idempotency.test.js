jest.mock('../redis', () => ({
  set: jest.fn(),
}));

jest.mock('../db/postgres', () => ({
  query: jest.fn(),
}));

const redis = require('../redis');
const pool = require('../db/postgres');
const idempotency = require('./idempotency');

let consoleError;

function res() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
});

test('skips requests without an idempotency key', async () => {
  const req = { headers: {}, customer_id: 'customer-1' };
  const out = res();
  const next = jest.fn();

  await idempotency(req, out, next);

  expect(redis.set).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledTimes(1);
});

test('claims a new idempotency key in redis', async () => {
  redis.set.mockResolvedValue('OK');

  const req = {
    headers: { 'idempotency-key': 'idem-1' },
    customer_id: 'customer-1',
  };
  const out = res();
  const next = jest.fn();

  await idempotency(req, out, next);

  expect(redis.set).toHaveBeenCalledWith('idem:customer-1:idem-1', '1', 'NX', 'EX', 86400);
  expect(req.idempotency_key).toBe('idem-1');
  expect(next).toHaveBeenCalledTimes(1);
});

test('returns original event id for durable duplicate', async () => {
  redis.set.mockResolvedValue(null);
  pool.query.mockResolvedValue({ rows: [{ event_id: 'event-1' }] });

  const req = {
    headers: { 'idempotency-key': 'idem-1' },
    customer_id: 'customer-1',
  };
  const out = res();
  const next = jest.fn();

  await idempotency(req, out, next);

  expect(pool.query).toHaveBeenCalledWith(
    'SELECT event_id FROM idempotency_keys WHERE customer_id = $1 AND key = $2',
    ['customer-1', 'idem-1']
  );
  expect(out.statusCode).toBe(409);
  expect(out.body).toEqual({ error: 'duplicate', event_id: 'event-1' });
  expect(next).not.toHaveBeenCalled();
});

test('returns 503 when dependency lookup fails', async () => {
  redis.set.mockRejectedValue(new Error('redis down'));

  const req = {
    headers: { 'idempotency-key': 'idem-1' },
    customer_id: 'customer-1',
  };
  const out = res();
  const next = jest.fn();

  await idempotency(req, out, next);

  expect(out.statusCode).toBe(503);
  expect(out.body).toEqual({ error: 'service unavailable' });
  expect(next).not.toHaveBeenCalled();
});
