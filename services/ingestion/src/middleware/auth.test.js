jest.mock('../redis', () => ({
  hgetall: jest.fn(),
  hmset: jest.fn(),
  expire: jest.fn(),
}));

jest.mock('../db/postgres', () => ({
  query: jest.fn(),
}));

const crypto = require('crypto');
const redis = require('../redis');
const pool = require('../db/postgres');
const auth = require('./auth');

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

test('rejects missing bearer token', async () => {
  const req = { headers: {} };
  const out = res();
  const next = jest.fn();

  await auth(req, out, next);

  expect(out.statusCode).toBe(401);
  expect(out.body).toEqual({ error: 'invalid or missing api key' });
  expect(next).not.toHaveBeenCalled();
});

test('uses cached api key lookup', async () => {
  redis.hgetall.mockResolvedValue({
    customer_id: 'customer-1',
    api_key_id: 'key-1',
    key_prefix: 'mk_live_ab',
  });

  const req = { headers: { authorization: 'Bearer raw-key' } };
  const out = res();
  const next = jest.fn();

  await auth(req, out, next);

  expect(req.customer_id).toBe('customer-1');
  expect(req.api_key_id).toBe('key-1');
  expect(req.api_key_prefix).toBe('mk_live_ab');
  expect(pool.query).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledTimes(1);
});

test('loads api key from postgres and caches it on miss', async () => {
  redis.hgetall.mockResolvedValue({});
  pool.query
    .mockResolvedValueOnce({
      rows: [{
        customer_id: 'customer-2',
        api_key_id: 'key-2',
        key_prefix: 'mk_live_cd',
      }],
    })
    .mockResolvedValueOnce({ rows: [] });

  const raw = 'new-raw-key';
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const req = { headers: { authorization: `Bearer ${raw}` } };
  const out = res();
  const next = jest.fn();

  await auth(req, out, next);

  expect(pool.query.mock.calls[0][1]).toEqual([hash]);
  expect(redis.hmset).toHaveBeenCalledWith(`key_cache:${hash}`, {
    customer_id: 'customer-2',
    api_key_id: 'key-2',
    key_prefix: 'mk_live_cd',
  });
  expect(redis.expire).toHaveBeenCalledWith(`key_cache:${hash}`, 300);
  expect(next).toHaveBeenCalledTimes(1);
});

test('returns 503 when dependency lookup fails', async () => {
  redis.hgetall.mockRejectedValue(new Error('redis down'));

  const req = { headers: { authorization: 'Bearer raw-key' } };
  const out = res();
  const next = jest.fn();

  await auth(req, out, next);

  expect(out.statusCode).toBe(503);
  expect(out.body).toEqual({ error: 'service unavailable' });
  expect(next).not.toHaveBeenCalled();
});
